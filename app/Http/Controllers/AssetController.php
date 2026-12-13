<?php

namespace App\Http\Controllers;

use App\Actions\CreateAsset;
use App\Actions\MarkAssetStored;
use App\Actions\UpdateCaseDetails;
use App\Http\Requests\UpdateCaseDetailsRequest;
use App\Http\Requests\UpdateAapNumberRequest;
use App\Actions\SubmitAapForReview;
use App\Http\Requests\UpdateAssetRequest;
use App\Actions\SubmitForCustodyReview;
use App\Actions\ResolveCustodyReview;
use Illuminate\Support\Facades\Storage;
use App\Services\PdfDocumentService;
use App\Http\Requests\UpdateStcpNumberRequest;
use App\Enums\AssetMode;
use App\Enums\AssetStatus;
use App\Enums\AssetType;
use App\Http\Requests\StoreAssetRequest;
use App\Models\Asset;
use App\Services\QrCodeService;
use Illuminate\Http\RedirectResponse;
use Illuminate\Support\Facades\DB;
use Illuminate\Http\Request;
use Inertia\Inertia;
use Inertia\Response;
use Illuminate\Support\Arr;

class AssetController extends Controller
{
    public function index(Request $request): Response
    {
        $this->authorize('viewAny', Asset::class);

        $allAssets = Asset::query()
            ->when($request->status, fn ($q, $status) => $q->where('current_status', $status))
            ->when($request->type, fn ($q, $type) => $q->where('type', $type))
            ->when($request->search, function ($q, $search) {
                $q->where(function ($query) use ($search) {
                    $query->where('asset_code', 'like', "%{$search}%")
                        ->orWhere('aap_number', 'like', "%{$search}%")
                        ->orWhere('species', 'like', "%{$search}%")
                        ->orWhere('municipality_of_origin', 'like', "%{$search}%");
                });
            })
            ->when($request->filled('incident_id'), fn ($q) => $q->where('incident_id', $request->integer('incident_id')))
            ->latest()
            ->get(['id', 'asset_code', 'aap_number', 'type', 'municipality_of_origin', 'current_status', 'created_at']);

        $grouped = $allAssets->groupBy('asset_code')->map(function ($group) {

            $first = $group->sortBy('id')->first();

            return [
                'asset_code'            => $first->asset_code,
                'first_asset_id'        => $first->id,
                'aap_number'            => $group->firstWhere(fn ($a) => $a->aap_number)?->aap_number,
                'item_count'            => $group->count(),
                'types'                 => $group->pluck('type')->map(fn ($t) => $t->value)->unique()->values(),
                'municipality_of_origin'=> $first->municipality_of_origin,
                'status_summary'        => $group->groupBy(fn ($a) => $a->current_status->value)
                                                ->map(fn ($g, $status) => ['status' => $status, 'count' => $g->count()])
                                                ->values(),
                'created_at'            => $first->created_at,
            ];
        })->sortByDesc('created_at')->values();

        $page = max(1, (int) $request->integer('page', 1));
        $perPage = 10;

        $paginated = new \Illuminate\Pagination\LengthAwarePaginator(
            $grouped->forPage($page, $perPage)->values(),
            $grouped->count(),
            $perPage,
            $page,
            ['path' => $request->url(), 'query' => $request->query()],
        );

        return Inertia::render('Assets/Index', [
            'assets' => $paginated,
            'filters' => $request->only(['status', 'type', 'search', 'incident_id']),
            'statuses' => collect(AssetStatus::cases())->map(fn ($s) => ['value' => $s->value, 'label' => $s->label()]),
            'types' => collect(AssetType::cases())->map(fn ($t) => ['value' => $t->value, 'label' => $t->label()]),
        ]);
    }

    public function create(): Response
    {
        $this->authorize('create', Asset::class);

        return Inertia::render('Assets/Create', [
            'types' => collect(AssetType::cases())->map(fn ($t) => [
                'value' => $t->value,
                'label' => $t->label(),
            ]),
            'modes' => collect(AssetMode::cases())->map(fn ($m) => [
                'value' => $m->value,
                'label' => $m->label(),
            ]),
            'municipalities' => collect(\App\Enums\Municipality::cases())->map(fn ($m) => [
                'value' => $m->value,
                'label' => $m->value,
            ]),
            'barangaysByMunicipality' => config('barangays'),
        ]);
    }

    public function store(StoreAssetRequest $request, CreateAsset $createAsset): RedirectResponse
    {
        $asset = $createAsset->execute($request->validated(), $request->user());

        return redirect()->route('assets.show', $asset)
            ->with('success', 'Asset intake recorded successfully.');
    }

    public function show(Request $request, Asset $asset, QrCodeService $qrCodeService): Response|RedirectResponse
    {
        $this->authorize('view', $asset);

        $primaryAsset = Asset::where('asset_code', $asset->asset_code)
            ->orderBy('id')
            ->first();

        if ($primaryAsset && $primaryAsset->id !== $asset->id) {
            return redirect()
                ->route('assets.show', $primaryAsset->id)
                ->with('info', "You were redirected to the primary record for {$asset->asset_code}.");
        }

        \App\Models\Notification::where('user_id', $request->user()->id)
            ->where('asset_id', $asset->id)
            ->whereNull('read_at')
            ->update(['read_at' => now()]);

        $asset->load([
            'incident.claimants',
            'incident.cases',
            'pieces',
            'creator',
            'acknowledgementReceipt.signedByCustodian',
            'jev.createdByAccounting',
            'disposals.donation',
            'qrScans.scannedBy',
            'documents.uploadedBy',
            'documents.verifiedBy',
            'statusHistory.changedBy.roles',
        ]);

        if (! ($request->user()?->can('update', $asset) ?? false)) {
            $asset->incident?->claimants->each->makeHidden(['id_number', 'contact_number']);
        }

        $relatedAssets = Asset::where('asset_code', $asset->asset_code)
            ->where('id', '!=', $asset->id)
            ->with(['acknowledgementReceipt', 'statusHistory.changedBy.roles', 'pieces'])
            ->get();

        $jevStatuses = ['for_disposal', 'donation_pending_jev_out', 'pending_release', 'donated', 'decayed', 'fabricated', 'released', 'forfeited', 'damaged'];
        
        $allStatusHistory = collect([$asset, ...$relatedAssets->all()])
            ->flatMap(fn ($a) => $a->statusHistory->map(function ($entry) use ($a) {
                $entry->asset_type = $a->type instanceof \App\Enums\AssetType
                    ? $a->type->value
                    : $a->type;
                return $entry;
            }))
            ->sortBy('changed_at')
            ->values()
            ->reduce(function ($carry, $entry) use ($jevStatuses) {
                if (($entry->event_type ?? 'status_change') !== 'status_change') {
                    $carry->push($entry);
                    return $carry;
                }
                $statusValue = $entry->getRawOriginal('status') ?? (
                    $entry->status instanceof \App\Enums\AssetStatus
                        ? $entry->status->value
                        : $entry->status
                );

                if (in_array($statusValue, $jevStatuses)) {
                    $carry->push($entry);
                    return $carry;
                }

                // Find existing entry with same status + notes
                $existingIndex = $carry->search(
                    fn ($e) => $e->status === $entry->status && $e->notes === $entry->notes
                );

                if ($existingIndex === false) {
                    $carry->push($entry);
                } elseif ($entry->changed_by && !$carry[$existingIndex]->changed_by) {
                    // Replace with the one that has a user attached
                    $carry[$existingIndex] = $entry;
                }

                return $carry;
            }, collect())
            ->sortBy('changed_at')
            ->values();
            
        $qrPayload = null;
        $qrSvg = null;

        if ($asset->acknowledgementReceipt?->signed_at) {
            $qrPayload = $qrCodeService->buildScanUrl($asset->qr_code_token);
            $qrSvg = $qrCodeService->generateSvg($qrPayload);
        }

        $pieceQrSvgs = [];
        foreach ($asset->pieces as $piece) {
            if ($piece->qr_code_token) {
                $payload = $qrCodeService->buildScanUrl($piece->qr_code_token);
                $pieceQrSvgs[$piece->id] = $qrCodeService->generateSvg($payload);
            }
        }

        foreach ($relatedAssets as $sibling) {
            foreach ($sibling->pieces as $piece) {
                if ($piece->qr_code_token) {
                    $payload = $qrCodeService->buildScanUrl($piece->qr_code_token);
                    $pieceQrSvgs[$piece->id] = $qrCodeService->generateSvg($payload);
                }
            }
        }

        $custodyStatuses = $asset->custodyDocumentStatuses();
        $allCustodyVerified = $asset->hasAllCustodyDocumentsVerified();

        $documentReviewStatus = [
            'all_verified' => $allCustodyVerified,
            'any_rejected' => in_array('rejected', $custodyStatuses, true),
            'can_approve'  => $allCustodyVerified,
            'show_panel'   => $allCustodyVerified,
            'statuses'     => $custodyStatuses,
        ];

        // Receipt may live on a sibling row of the same asset_code
        $receipt = $asset->acknowledgementReceipt
            ?? $relatedAssets->pluck('acknowledgementReceipt')->filter()->first();

        // Other asset rows linked to the same incident: edits to incident fields affect them too.
        $sharedIncidentCount = $asset->incident_id
            ? Asset::where('incident_id', $asset->incident_id)
                ->where('id', '!=', $asset->id)
                ->count()
            : 0;

        // The confiscation flag is switched on automatically for abandoned apprehensions
        // (CreateAsset, DAO 97-32). Treat it as "automatic" only while nothing points to an
        // issued order: apprehended, no claimant, and no uploaded confiscation order.
        $confiscationAuto = $asset->has_confiscation_order
            && $asset->mode === AssetMode::Apprehended
            && $asset->incident !== null
            && $asset->incident->claimants->isEmpty()
            && empty($asset->incident->confiscation_order_path)
            && ! $asset->documents->contains(
                fn ($d) => $d->getRawOriginal('document_type') === 'confiscation_order'
            );

        $pdfReady = fn ($r) => $r?->pdf_path
            && Storage::disk('local')->exists($r->pdf_path);

        return Inertia::render('Assets/Show', [
            'asset' => $asset,
            'qrPayload' => $qrPayload,
            'allStatusHistory' => $allStatusHistory,
            'qrSvg' => $qrSvg,
            'pieceQrSvgs' => $pieceQrSvgs, 
            'relatedAssets' => $relatedAssets,
            'confiscationAuto' => $confiscationAuto,
            'sharedIncident' => $sharedIncidentCount > 0
                ? ['other_assets_count' => $sharedIncidentCount]
                : null,
            'requiredDocumentTypes' => collect($asset->requiredDocumentTypes())->map(fn ($t) => [
                'value' => $t->value,
                'label' => $t->label(),
            ]),
            'speciesOptions' => [
                'Narra', 'Coco Lumber', 'Mahogany', 'Molave', 'Yakal', 'Ipil',
                'Kamagong', 'Tanguile', 'Lauan', 'Apitong', 'Gmelina', 'Falcata',
                'Bamboo', 'Others',
            ],
            'equipmentOptions' => [
                'Chainsaw', 'Power Saw', 'Handheld Circular Saw',
                'Winch / Cable Puller', 'Hand Tools (Axe, Bolo, Wedge)', 'Others',
            ],
            'modes' => collect(AssetMode::cases())->map(fn ($m) => [
                'value' => $m->value,
                'label' => $m->label(),
            ]),
            'municipalities' => collect(\App\Enums\Municipality::cases())->map(fn ($m) => [
                'value' => $m->value,
                'label' => $m->value,
            ]),
            'barangaysByMunicipality' => config('barangays'),
            'hasAllRequiredDocuments' => $asset->hasAllRequiredDocuments(),
            'can' => [
                'submitForCustodyReview' => $request->user()->can('submitForCustodyReview', $asset),
                'submitAapForReview' => $request->user()?->can('submitAapForReview', $asset) ?? false,
                'resolveCustodyReview'   => $request->user()->can('resolveCustodyReview', $asset),
                'markStored' => ($request->user()?->can('markStored', $asset) ?? false) && $allCustodyVerified,
                'generateQr'        => $request->user()?->can('generateQr', $asset) ?? false,
                'updateAap'         => $request->user()?->can('updateAap', $asset) ?? false,
                'createJev'         => $request->user()?->can('create', \App\Models\Jev::class) ?? false,
                'uploadJev'         => $asset->jev ? ($request->user()?->can('upload', $asset->jev) ?? false) : false,
                'resolveCase'       => $request->user()?->can('updateCaseStatus', $asset) ?? false,
                'releaseDonation'   => $request->user()?->can('disposals.process') ?? false,
                'viewDisposalHistory' => $request->user()?->can('viewAny', \App\Models\Disposal::class) ?? false,
                'processDisposal'   => $request->user()?->can('create', \App\Models\Disposal::class) ?? false,
                'uploadEvidence'    => $request->user()?->can('documents.upload') ?? false,
                'verifyDocuments'   => $request->user()?->can('documents.verify') ?? false,
                'updateConfiscationNumber' => $request->user()?->can('updateConfiscationNumber', $asset) ?? false,
                'issueJevOut'       => $request->user()?->can('jev.create') ?? false,
                'uploadJevOut'      => $request->user()?->can('jev.upload') ?? false,
                'edit'              => $request->user()?->can('update', $asset) ?? false,
                'updateCaseDetails' => $asset->has_ongoing_case
                    && ($request->user()?->can('assets.update_case') ?? false)
                    && ($request->user()?->can('editAssetInformation', $asset) ?? false),
            ],
            'aapDocumentUploaded' => $asset->hasAapDocument(),
            'confiscationNumberMissing' => blank($asset->confiscation_order_number)
                && $asset->documents()
                    ->whereIn('document_type', ['confiscation_order', 'forfeiture_order'])
                    ->whereIn('status', ['pending', 'verified'])
                    ->exists(),
            'documentReviewStatus' => $documentReviewStatus,
            'acknowledgementReceipt' => $allCustodyVerified && $pdfReady($receipt)
                ? ['id' => $receipt->id, 'pdf_path' => $receipt->pdf_path]
                : null,
        ]);
    }
    

    public function byCode(Request $request, string $assetCode)
    {
        $items = Asset::where('asset_code', $assetCode)
            ->with(['acknowledgementReceipt', 'creator', 'jev', 'disposals.donation', 'pieces'])
            ->get();

        abort_if($items->isEmpty(), 404);

        foreach ($items as $item) {
            $this->authorize('view', $item);
        }

        return response()->json(['items' => $items]);
    }

    public function updateAapNumber(UpdateAapNumberRequest $request, Asset $asset, \App\Services\AuditLogService $auditLog, \App\Services\AssetInfoHistoryService $history): RedirectResponse
    {
        $this->authorize('updateAap', $asset);

        $before = $asset->only('aap_number');

        Asset::where('asset_code', $asset->asset_code)
            ->update(['aap_number' => $request->validated('aap_number')]);

        $after = $asset->fresh()->only('aap_number');

        $history->record($asset, $history->diff($before, $after, ['aap_number' => 'AAP No.']), $request->user()->id);
        $auditLog->log('asset.aap_number_updated', $asset, $before, $after, $request->user()->id);

        return back()->with('success', 'AAP No. updated.');
    }

    public function updateStcpNumber(UpdateStcpNumberRequest $request, Asset $asset, \App\Services\AuditLogService $auditLog, \App\Services\AssetInfoHistoryService $history): RedirectResponse
    {
        $this->authorize('editAssetInformation', $asset);

        $before = $asset->only('stcp_number');

        Asset::where('asset_code', $asset->asset_code)
            ->update(['stcp_number' => $request->validated('stcp_number')]);

        $after = $asset->fresh()->only('stcp_number');

        $history->record($asset, $history->diff($before, $after, ['stcp_number' => 'STCP No.']), $request->user()->id);
        $auditLog->log('asset.stcp_number_updated', $asset, $before, $after, $request->user()->id);

        return back()->with('success', 'STCP No. updated.');
    }

    public function updateConfiscationOrderNumber(Request $request, Asset $asset, \App\Services\AuditLogService $auditLog, \App\Services\AssetInfoHistoryService $history): RedirectResponse
    {
        $this->authorize('updateConfiscationNumber', $asset);

        $data = $request->validate(['confiscation_order_number' => ['required', 'string', 'max:100']]);
        $before = $asset->only('confiscation_order_number');

        Asset::where('asset_code', $asset->asset_code)->update($data);

        $after = $asset->fresh()->only('confiscation_order_number');

        $history->record($asset, $history->diff($before, $after, ['confiscation_order_number' => 'Confiscation / Forfeiture Order No.']), $request->user()->id);
        $auditLog->log('asset.confiscation_order_number_updated', $asset, $before, $after, $request->user()->id);

        return back()->with('success', 'Order number updated.');
    }

    public function markStored(Asset $asset, MarkAssetStored $action): RedirectResponse
    {
        $this->authorize('markStored', $asset);

        $action->execute($asset, request()->user());

        return back()->with('success', 'Asset marked as stored.');
    }

    public function printStickers(Asset $asset, PdfDocumentService $pdfService)
    {
        $this->authorize('view', $asset);

        $path = $pdfService->generateAssetTagStickers($asset);
        $content = Storage::disk('local')->get($path);

        return response($content, 200, [
            'Content-Type' => 'application/pdf',
            'Content-Disposition' => 'inline; filename="stickers-'.$asset->asset_code.'.pdf"',
        ]);
    }

    public function resolveTrial(Asset $asset, \App\Actions\ResolveTrial $action): RedirectResponse
    {
        $this->authorize('updateCaseStatus', $asset);

        $action->execute($asset, request()->user());

        return back()->with('success', 'Case resolved. Asset cleared for accounting.');
    }

    public function updateCaseDetails(UpdateCaseDetailsRequest $request, Asset $asset, UpdateCaseDetails $action): RedirectResponse
    {
        $this->authorize('editAssetInformation', $asset);
        
        $action->execute($asset, $request->validated(), $request->user());

        return back()->with('success', 'Case details updated.');
    }

    public function update(
        UpdateAssetRequest $request,
        Asset $asset,
        \App\Services\AuditLogService $auditLog,
        \App\Services\AssetInfoHistoryService $history,
    ): RedirectResponse {
        $assetFields = [
            'location_apprehended', 'apprehending_agency', 'mode',
            'has_ongoing_case', 'has_confiscation_order',
        ];
        $incidentFields = [
            'date_of_apprehension', 'time_of_apprehension', 'place_of_apprehension',
            'barangay', 'sitio',
            'area', 'coordinates', 'apprehending_party',
        ];



        $asset->loadMissing('incident.claimants');

        $snapshot = fn (Asset $a) => $a->only($assetFields)
            + ($a->incident
                ? $a->incident->only($incidentFields) + [
                    'has_claimant' => (bool) $a->incident->has_claimant,
                    'claimants'    => $a->incident->claimants
                        ->map(fn ($c) => trim("{$c->name} — {$c->address}"))
                        ->implode('; '),
                ]
                : []);

        $before         = $asset->only($assetFields);
        $snapshotBefore = $snapshot($asset);

        DB::transaction(function () use ($request, $asset, $assetFields, $incidentFields) {
            $asset->update($request->only($assetFields));

            if (! $asset->incident_id) {
                return;
            }

            $incidentData = array_filter(
                $request->only($incidentFields),
                fn ($v) => $v !== null,
            );

            if ($request->has('sitio')) {
                $incidentData['sitio'] = $request->input('sitio'); // allow clearing the optional field
            }

            if ($request->has('has_claimant') && $request->input('mode') !== 'turned_over') {
                $claimants = $request->boolean('has_claimant')
                    ? ($request->validated('claimants') ?? [])
                    : [];

                $incidentData['has_claimant'] = count($claimants) > 0;
                $incidentData['is_abandoned'] = count($claimants) === 0;

                $incident = $asset->incident;
                $keepIds = [];
                foreach ($claimants as $c) {
                    $attrs = Arr::only($c, ['name', 'address', 'date_of_birth', 'id_type', 'id_number']);
                    $existing = isset($c['id']) ? $incident->claimants()->whereKey($c['id'])->first() : null;
                    if ($existing) {
                        $existing->update($attrs); 
                        $keepIds[] = $existing->id;
                    } else {
                        $keepIds[] = $incident->claimants()->create($attrs)->id;
                    }
                }
                $incident->claimants()->whereNotIn('id', $keepIds)->delete();
            }

            if (! empty($incidentData)) {
                $asset->incident()->update($incidentData);
            }
        });

        $asset->refresh()->load('incident.claimants');

        $history->record(
            $asset,
            $history->diff(
                $snapshotBefore,
                $snapshot($asset),
                \App\Services\AssetInfoHistoryService::ASSET_LABELS,
                \App\Services\AssetInfoHistoryService::PRIVATE_FIELDS,
            ),
            $request->user()->id,
        );

        $auditLog->log(
            'asset.updated',
            $asset,
            $before,
            $asset->only($assetFields),
            $request->user()->id,
        );

        return back()->with('success', 'Asset updated successfully.');
    }

    public function submitForCustodyReview(Asset $asset, SubmitForCustodyReview $action): \Illuminate\Http\RedirectResponse
    {
        $this->authorize('submitForCustodyReview', $asset);

        $action->execute($asset);

        return back()->with('success', 'Asset submitted for custody review.');
    }

    public function resolveCustodyReview(Asset $asset, ResolveCustodyReview $action): \Illuminate\Http\RedirectResponse
    {
        $this->authorize('resolveCustodyReview', $asset);

        $validated = request()->validate([
            'decision' => ['required', 'in:approved,returned'],
            'remarks'  => ['nullable', 'string', 'max:1000'],
        ]);

        if ($validated['decision'] === 'approved' && ! $asset->hasAllCustodyDocumentsVerified()) {
            return back()->withErrors([
                'decision' => 'All required documents must be verified before custody review can be approved.',
            ]);
        }

        $action->execute($asset, $validated['decision'], $validated['remarks'] ?? null);

        return back()->with('success', 'Custody review ' . $validated['decision'] . '.');
    }

    public function submitAapForReview(Asset $asset, SubmitAapForReview $action): RedirectResponse
    {
        $this->authorize('submitAapForReview', $asset);

        $action->execute($asset);

        return back()->with('success', 'AAP document submitted for verification. Custodian has been notified.');
    }
}