<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Casts\Attribute;

class Incident extends Model
{
    protected $fillable = [
        'incident_code',
        'date_of_apprehension',
        'place_of_apprehension',
        'time_of_apprehension',
        'barangay',
        'sitio',
        'area',
        'coordinates',
        'has_claimant',
        'apprehending_party',
        'initial_custodian_name',
        'date_report_submitted',
        'confiscation_order_path',
        'created_by',
    ];

    protected function casts(): array
    {
        return [
            'date_of_apprehension' => 'date:Y-m-d',
            'date_report_submitted' => 'date',
            'has_claimant' => 'boolean',
        ];
    }

    public function assets(): HasMany
    {
        return $this->hasMany(Asset::class);
    }

    public function creator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    public function claimants(): HasMany
    {
        return $this->hasMany(IncidentClaimant::class)->orderBy('id');
    }

    public function cases(): HasMany
    {
        return $this->hasMany(IncidentCase::class)->orderBy('id');
    }

    protected function timeOfApprehension(): Attribute
    {
        return Attribute::make(
            get: fn ($value) => $value ? substr($value, 0, 5) : null,
        );
    }
}