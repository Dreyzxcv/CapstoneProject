<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class IncidentCase extends Model
{
    public const MAX_PER_INCIDENT = 20;

    /** Fields a user can fill in. All optional. */
    public const FIELDS = ['case_number', 'charge', 'court_branch', 'next_hearing_date', 'case_outcome'];

    protected $fillable = ['incident_id', ...self::FIELDS];

    protected $hidden = ['source_asset_ids'];

    protected function casts(): array
    {
        return [
            'next_hearing_date' => 'date:Y-m-d',
            'source_asset_ids'  => 'array',
        ];
    }

    public function incident(): BelongsTo
    {
        return $this->belongsTo(Incident::class);
    }

    public static function isBlank(array $case): bool
    {
        foreach (self::FIELDS as $field) {
            if (filled($case[$field] ?? null)) {
                return false;
            }
        }

        return true;
    }

    /** Readable one-line-per-case text for history and audit entries. */
    public static function summarize(iterable $cases): string
    {
        $lines = [];
        foreach ($cases as $case) {
            $lines[] = implode(' · ', array_filter([
                $case->case_number ?: 'No case number',
                $case->charge,
                $case->court_branch,
                $case->next_hearing_date ? 'hearing ' . $case->next_hearing_date->format('Y-m-d') : null,
                $case->case_outcome ? 'outcome: ' . $case->case_outcome : null,
            ]));
        }

        return implode('; ', $lines);
    }
}