<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class IncidentClaimant extends Model
{
    protected $fillable = [
        'incident_id', 'name', 'address', 'contact_number', 'date_of_birth', 'id_type', 'id_number',
    ];

    protected $casts = [
        'date_of_birth' => 'date',
    ];

    protected $appends = ['masked_id_number', 'masked_contact_number'];

    public function incident(): BelongsTo
    {
        return $this->belongsTo(Incident::class);
    }

    public function getMaskedIdNumberAttribute(): ?string
    {
        return self::mask($this->id_number);
    }

    public function getMaskedContactNumberAttribute(): ?string
    {
        return self::mask($this->contact_number);
    }

    public static function mask(?string $value, int $visible = 4): ?string
    {
        if ($value === null || $value === '') {
            return $value;
        }

        $chars = mb_str_split($value);
        $total = count(array_filter($chars, fn ($c) => ctype_alnum($c)));
        $seen  = 0;

        return implode('', array_map(function ($c) use (&$seen, $total, $visible) {
            if (! ctype_alnum($c)) {
                return $c;
            }
            $seen++;
            return ($total > $visible && $seen > $total - $visible) ? $c : '•';
        }, $chars));
    }
}