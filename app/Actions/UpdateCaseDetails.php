<?php
// app/Actions/UpdateCaseDetails.php

namespace App\Actions;

use App\Models\Asset;
use App\Models\IncidentCase;
use App\Models\User;
use App\Services\AuditLogService;
use App\Services\AssetInfoHistoryService;
use DomainException;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\DB;

class UpdateCaseDetails
{
    public function __construct(
        protected AuditLogService $auditLogService,
        protected AssetInfoHistoryService $historyService,
    ) {}

    public function execute(Asset $asset, array $data, User $user): Asset
    {
        if (! $asset->has_ongoing_case) {
            throw new DomainException('This asset does not have an ongoing case.');
        }

        if ($asset->incident_id) {
            return $this->syncIncidentCases($asset, $data['cases'] ?? [], $user);
        }

        // Assets with no incident keep the asset-level fields.
        $tracked = ['case_number', 'court_branch', 'next_hearing_date', 'case_outcome'];
        $before  = $asset->only($tracked);

        $asset->update([
            'case_number' => $data['case_number'] ?? $asset->case_number,
            'court_branch' => $data['court_branch'] ?? $asset->court_branch,
            'next_hearing_date' => $data['next_hearing_date'] ?? $asset->next_hearing_date,
            'case_outcome' => $data['case_outcome'] ?? $asset->case_outcome,
        ]);

        $fresh = $asset->fresh();
        $after = $fresh->only($tracked);

        $this->historyService->record($fresh, $this->historyService->diff($before, $after, [
            'case_number'       => 'Case number',
            'court_branch'      => 'Court / branch',
            'next_hearing_date' => 'Next hearing date',
            'case_outcome'      => 'Case outcome',
        ]), $user->id);

        $this->auditLogService->log('asset.case_details_updated', $asset, $before, $after, $user->id);

        return $fresh;
    }

    /**
     * Replace the incident's case list with what was submitted.
     * Does not touch any asset status.
     */
    protected function syncIncidentCases(Asset $asset, array $rows, User $user): Asset
    {
        DB::transaction(function () use ($asset, $rows, $user) {
            $incident = $asset->incident;
            $existing = $incident->cases()->lockForUpdate()->get()->keyBy('id');
            $before   = ['incident_cases' => IncidentCase::summarize($existing)];
            $keep     = [];

            foreach ($rows as $row) {
                if (IncidentCase::isBlank($row)) {
                    continue;
                }

                $attrs = Arr::only($row, IncidentCase::FIELDS);
                $id    = $row['id'] ?? null;

                if ($id === null) {
                    $keep[] = $incident->cases()->create($attrs)->id;
                    continue;
                }

                // Never edit a case that belongs to another incident.
                $case = $existing->get((int) $id);
                if (! $case) {
                    throw new DomainException('That case no longer exists for this incident. Reload and try again.');
                }

                // A copy, so $existing still holds the old values.
                (clone $case)->fill($attrs)->save();
                $keep[] = $case->id;
            }

            $incident->cases()->whereNotIn('id', $keep)->delete();

            $after = ['incident_cases' => IncidentCase::summarize($incident->cases()->get())];

            $this->historyService->record($asset, $this->historyService->diff($before, $after, [
                'incident_cases' => 'Legal cases',
            ]), $user->id);

            $this->auditLogService->log('asset.case_details_updated', $asset, $before, $after, $user->id);
        });

        return $asset->fresh();
    }
}