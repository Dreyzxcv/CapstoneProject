<?php
// app/Models/Asset.php

namespace App\Models;

use App\Enums\AssetMode;
use App\Enums\AssetStatus;
use App\Enums\AssetType;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Database\Eloquent\Relations\MorphMany;
use App\Enums\DocumentType;
use App\Enums\DocumentStatus;

class Asset extends Model
{
    protected $hidden = ['qr_code_token'];

    protected $fillable = [
        'incident_id',
        'asset_code',
        'item_number',
        'aap_number',
        'stcp_number',
        'type',
        'species',
        'aap_review_requested',
        'aap_review_requested_at',
        'custody_review_status',
        'custody_review_submitted_at',
        'custody_review_submitted_by',
        'custody_review_remarks',
        'equipment_type',
        'vehicle_type',
        'description',
        'quantity', 'quantity_unit', 'length', 'width', 'height', 'volume_bd_ft', 'volume_cu_m',
        'disposed_quantity', 'disposed_volume_bd_ft', 'disposed_volume_cu_m',
        'estimated_value',
        'plate_number',
        'municipality_of_origin',
        'location_apprehended',
        'apprehending_agency',
        'mode',
        'has_ongoing_case',
        'has_confiscation_order',
        'confiscation_order_number',
        'case_number',
        'court_branch',
        'next_hearing_date',
        'appeal_deadline',
        'current_status',
        'qr_code_token',
        'metadata',
        'created_by',
    ];

    protected function casts(): array
    {
        return [
            'type' => AssetType::class,
            'mode' => AssetMode::class,
            'current_status' => AssetStatus::class,
            'custody_review_status' => 'string',
            'has_ongoing_case' => 'boolean',
            'has_confiscation_order' => 'boolean',
            'aap_review_requested' => 'boolean',
            'aap_review_requested_at' => 'datetime',
            'appeal_deadline' => 'datetime',
            'metadata' => 'array',
            'quantity' => 'integer',
            'item_number' => 'integer',
            'length' => 'decimal:2', 
            'width' => 'decimal:2',
            'height' => 'decimal:2',
            'volume_bd_ft' => 'decimal:2',
            'volume_cu_m' => 'decimal:4',
            'estimated_value' => 'decimal:2',
            'next_hearing_date' => 'date',
            'disposed_quantity' => 'integer',
            'disposed_volume_bd_ft' => 'decimal:2',
            'disposed_volume_cu_m' => 'decimal:4',
        ];
    }

    public function itemLabel(): ?string
    {
        return match ($this->type) {
            AssetType::Equipment => $this->equipment_type,
            AssetType::Vehicle => $this->vehicle_type,
            default => $this->species,
        };
    }

    public function incident(): BelongsTo
    {
        return $this->belongsTo(Incident::class);
    }

    public function creator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    public function statusHistory(): HasMany
    {
        return $this->hasMany(AssetCaseStatusHistory::class);
    }

    public function acknowledgementReceipt(): HasOne
    {
        return $this->hasOne(AcknowledgementReceipt::class);
    }

    public function jev(): HasOne
    {
        return $this->hasOne(Jev::class, 'asset_code', 'asset_code')
            ->where('asset_type', $this->type instanceof \App\Enums\AssetType
                ? $this->type->value
                : $this->type);
    }

    public function disposals(): HasMany
    {
        return $this->hasMany(Disposal::class);
    }

    public function latestDisposal(): HasOne
    {
        return $this->hasOne(Disposal::class)->latestOfMany();
    }

    public function remainingQuantity(): int
    {
        return max(0, ($this->quantity ?? 1) - ($this->disposed_quantity ?? 0));
    }

    public function remainingVolumeBdFt(): ?float
    {
        if ($this->volume_bd_ft === null) {
            return null;
        }

        return max(0, (float) $this->volume_bd_ft - (float) ($this->disposed_volume_bd_ft ?? 0));
    }

    public function isFullyDisposed(): bool
    {
        return $this->remainingQuantity() <= 0;
    }

    public function pieces(): HasMany
    {
        return $this->hasMany(AssetPiece::class)->orderBy('piece_number');
    }

    public function qrScans(): HasMany
    {
        return $this->hasMany(QrScan::class);
    }

    public function documents(): MorphMany
    {
        return $this->morphMany(Document::class, 'attachable');
    }

    public function custodyReceipt(): ?AcknowledgementReceipt
    {
        if ($this->acknowledgementReceipt) {
            return $this->acknowledgementReceipt;
        }

        return $this->incident
            ?->assets()
            ->whereHas('acknowledgementReceipt')
            ->with('acknowledgementReceipt')
            ->first()
            ?->acknowledgementReceipt;
    }

    /**
     * Required upload set per NewFlow.pdf Stage 1: Apprehended intakes need
     * DAO Form / Tally Sheet / AAP; Turned Over intakes follow the separate
     * "STCP Document Ingestion" branch and only need the STCP document.
     */
    public function requiredDocumentTypes(): array
    {
        return match ($this->mode) {
            AssetMode::TurnedOver => [
                DocumentType::StcpDocument,
            ],
            default => [
                DocumentType::DaoForm,
                DocumentType::TallySheet,
                DocumentType::SeizureOrder,
                DocumentType::AapDocument,
                DocumentType::ConfiscationOrder,
            ],
        };
    }

    public function blockingDocumentTypes(): array
    {
        return match ($this->mode) {
            AssetMode::TurnedOver => [
                DocumentType::StcpDocument,
            ],
            default => [
                DocumentType::DaoForm,
                DocumentType::TallySheet,
                DocumentType::SeizureOrder,
            ],
        };
    }

    public function hasAllRequiredDocuments(): bool
    {
        $required = $this->blockingDocumentTypes();

        if (empty($required)) {
            return true;
        }

        $uploadedTypes = $this->documents()
            ->whereIn('status', [
                \App\Enums\DocumentStatus::Pending->value,
                \App\Enums\DocumentStatus::Verified->value,
            ])
            ->pluck('document_type')
            ->map(fn ($t) => $t instanceof \App\Enums\DocumentType ? $t->value : $t)
            ->unique();

        foreach ($required as $type) {
            if (! $uploadedTypes->contains($type->value)) {
                return false;
            }
        }

        return true;
    }

    public function hasAllRequiredDocumentsVerified(): bool
    {
        $required = $this->blockingDocumentTypes();

        if (empty($required)) {
            return true;
        }

        $verifiedTypes = $this->documents()
            ->where('status', \App\Enums\DocumentStatus::Verified->value)
            ->pluck('document_type')
            ->map(fn ($t) => $t instanceof \App\Enums\DocumentType ? $t->value : $t)
            ->unique();

        foreach ($required as $type) {
            if (! $verifiedTypes->contains($type->value)) {
                return false;
            }
        }

        return true;
    }

    public function hasAapDocument(): bool
    {
        return $this->documents()
            ->where('document_type', DocumentType::AapDocument->value)
            ->whereIn('status', [
                DocumentStatus::Pending->value,
                DocumentStatus::Verified->value,
            ])
            ->exists();
    }

    public function hasAapDocumentVerified(): bool
    {
        return $this->documents()
            ->where('document_type', DocumentType::AapDocument->value)
            ->where('status', DocumentStatus::Verified->value)
            ->exists();
    }

    public function scopeWithoutPieces($query)
    {
        return $query->whereNotExists(function ($sub) {
            $sub->selectRaw('1')
                ->from('asset_pieces')
                ->whereColumn('asset_pieces.asset_id', 'assets.id');
        });
    }

    public function primaryRecord(): self
    {
        return static::where('asset_code', $this->asset_code)->orderBy('id')->first() ?? $this;
    }

    /**
     * Latest status per custody-gate document type: 'verified' | 'pending' | 'rejected' | 'missing'.
     */
    public function custodyDocumentStatuses(): array
    {
        $primary = $this->primaryRecord();
        $types = collect($primary->requiredDocumentTypes());

        $latest = $primary->documents()
            ->whereIn('document_type', $types->map(fn ($t) => $t->value)->all())
            ->orderByDesc('id')
            ->get()
            ->groupBy(fn ($d) => $d->getRawOriginal('document_type'))
            ->map(fn ($group) => $group->first());

        return $types->mapWithKeys(function ($type) use ($latest) {
            $doc = $latest->get($type->value);

            return [$type->value => $doc ? ($doc->getRawOriginal('status') ?? 'pending') : 'missing'];
        })->all();
    }

    public function hasAllCustodyDocumentsVerified(): bool
    {
        $statuses = $this->custodyDocumentStatuses();

        return $statuses !== [] && collect($statuses)->every(fn ($s) => $s === 'verified');
    }
}