<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Additive: the old assets.case_* columns are left untouched.
 */
return new class extends Migration
{
    private const FIELDS = ['case_number', 'court_branch', 'next_hearing_date', 'case_outcome'];

    public function up(): void
    {
        Schema::create('incident_cases', function (Blueprint $table) {
            $table->id();
            $table->foreignId('incident_id')->constrained()->cascadeOnDelete();
            $table->string('case_number')->nullable();
            $table->string('charge')->nullable();
            $table->string('court_branch')->nullable();
            $table->date('next_hearing_date')->nullable();
            $table->string('case_outcome')->nullable();
            // Which assets held these details before the migration (null for new cases).
            $table->json('source_asset_ids')->nullable();
            $table->timestamps();
        });

        $byIncident = DB::table('assets')
            ->whereNotNull('incident_id')
            ->where(function ($q) {
                foreach (self::FIELDS as $field) {
                    $q->orWhereNotNull($field);
                }
            })
            ->orderBy('id')
            ->get(['id', 'incident_id', ...self::FIELDS])
            ->groupBy('incident_id');

        foreach ($byIncident as $incidentId => $assets) {
            foreach ($this->mergeCases($assets) as $case) {
                DB::table('incident_cases')->insert([
                    ...$case,
                    'incident_id'      => $incidentId,
                    'source_asset_ids' => json_encode($case['source_asset_ids']),
                    'created_at'       => now(),
                    'updated_at'       => now(),
                ]);
            }
        }
    }

    public function down(): void
    {
        // Cases added or edited after this migration exist only in this table.
        Schema::dropIfExists('incident_cases');
    }

    /**
     * Collapse the asset-level details of ONE incident into distinct cases.
     * Public so it can be tested without a database.
     */
    public function mergeCases(iterable $assets): array
    {
        $cases = [];

        foreach ($assets as $asset) {
            $row = [];
            foreach (self::FIELDS as $field) {
                $value = trim((string) ($asset->{$field} ?? ''));
                if ($field === 'next_hearing_date') {
                    $value = substr($value, 0, 10);
                }
                $row[$field] = $value === '' ? null : $value;
            }

            if (count(array_filter($row, fn ($v) => $v !== null)) === 0) {
                continue;
            }

            $match = null;
            foreach ($cases as $i => $case) {
                if ($this->isSameCase($case, $row)) {
                    $match = $i;
                    break;
                }
            }

            if ($match === null) {
                $cases[] = $row + ['source_asset_ids' => [$asset->id]];
                continue;
            }

            foreach (self::FIELDS as $field) {
                $cases[$match][$field] ??= $row[$field];
            }
            $cases[$match]['source_asset_ids'][] = $asset->id;
        }

        return $cases;
    }

    /**
     * Same case = identical details, or the same case number with no
     * conflicting values. Any conflict keeps both, so nothing is lost.
     */
    private function isSameCase(array $a, array $b): bool
    {
        $norm = fn (?string $v) => $v === null
            ? null
            : mb_strtolower(preg_replace('/\s+/', ' ', $v));

        $identical = true;
        $conflict  = false;

        foreach (self::FIELDS as $field) {
            $left  = $norm($a[$field]);
            $right = $norm($b[$field]);

            if ($left !== $right) {
                $identical = false;
                if ($left !== null && $right !== null) {
                    $conflict = true;
                }
            }
        }

        if ($identical) {
            return true;
        }

        return $a['case_number'] !== null && $b['case_number'] !== null && ! $conflict;
    }
};