<?php

namespace App\Http\Controllers;

use App\Models\AcknowledgementReceipt;
use App\Models\Asset;
use App\Models\Disposal;
use App\Models\Document;
use App\Models\IcsRecord;
use App\Models\Jev;
use App\Models\ParRecord;
use App\Enums\DocumentStatus;
use App\Enums\DocumentType;
use App\Http\Requests\UploadRequiredDocumentRequest;
use App\Http\Requests\VerifyDocumentRequest;
use App\Services\AuditLogService;
use App\Http\Requests\UploadEvidenceRequest;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\StreamedResponse;
use App\Enums\AssetStatus;
use App\Services\AssetLifecycleService;
use App\Services\NotificationService;
use App\Models\User;
use App\Actions\ResolveCustodyReview;

class DocumentController extends Controller
{
    public function download(Request $request, string $path): StreamedResponse
    {
        $user = $request->user();
        abort_unless($user, 403);

        $decodedPath = base64_decode($path, true);
        abort_if($decodedPath === false, 404);

        // Reject path traversal / null-byte tricks before doing anything else.
        abort_if(Str::contains($decodedPath, ['..', "\0"]), 404);
        abort_unless(Str::startsWith($decodedPath, 'documents/'), 404);

        abort_unless(Storage::disk('local')->exists($decodedPath), 404);

        $asset = $this->resolveOwningAsset($decodedPath);

        // If we can't determine an owning asset at all, fail closed rather
        // than serve the file to an authenticated-but-unrelated user.
        abort_if($asset === null, 404);

        $this->authorize('view', $asset);

        if (
            str_starts_with($decodedPath, 'documents/receipts/')
            && ! $asset->hasAllCustodyDocumentsVerified()
        ) {
            abort(403, 'The receipt is unavailable until all required documents are verified.');
        }

        $downloadName = $this->resolveDownloadName($decodedPath);

        $mimeType = Storage::disk('local')->mimeType($decodedPath);
        $isPreviewable = str_starts_with((string) $mimeType, 'image/') || $mimeType === 'application/pdf';


        return Storage::disk('local')->download($decodedPath, $downloadName, $isPreviewable
            ? ['Content-Disposition' => 'inline; filename="' . $downloadName . '"']
            : []);
    }

    /**
     * Resolve the Asset a generated or uploaded document belongs to, so we
     * can run it through AssetPolicy::view instead of only checking
     * "is authenticated."    
     */
    protected function resolveOwningAsset(string $path): ?Asset
    {
        return match (true) {
            str_starts_with($path, 'documents/receipts/') =>
                AcknowledgementReceipt::where('pdf_path', $path)->first()?->asset,

            str_starts_with($path, 'documents/jevs/') =>
                Jev::where('pdf_path', $path)->first()?->asset,

            str_starts_with($path, 'documents/disposals/') =>
                Disposal::where('report_pdf_path', $path)->first()?->asset,

            str_starts_with($path, 'documents/ics/') =>
                IcsRecord::where('pdf_path', $path)->first()?->disposal?->asset,

            str_starts_with($path, 'documents/par/') =>
                ParRecord::where('pdf_path', $path)->first()?->disposal?->asset,

            str_starts_with($path, 'documents/donations/release-photos/') =>
                \App\Models\Donation::where('release_photo_path', $path)->first()?->disposals?->first()?->asset,

            str_starts_with($path, 'documents/release-orders/') =>
                \App\Models\Donation::where('release_order_pdf_path', $path)->first()?->disposals?->first()?->asset,

            str_starts_with($path, 'documents/donations/') && str_contains($path, '/waybill-') =>
                \App\Models\Donation::where('waybill_pdf_path', $path)->first()?->disposals?->first()?->asset,

            str_starts_with($path, 'documents/donations/') =>
                \App\Models\Donation::where('deed_of_donation_path', $path)
                    ->first()?->disposals?->first()?->asset,

            default => Document::where('file_path', $path)
                ->first()
                ?->attachable instanceof Disposal
                    ? Document::where('file_path', $path)->first()->attachable->asset
                    : Document::where('file_path', $path)->first()?->attachable,
        };
    }

    protected function resolveDownloadName(string $path): string
    {
        $doc = Document::where('file_path', $path)->value('original_name');
        if ($doc) return $doc;

        if (str_starts_with($path, 'documents/receipts/')) {
            $receipt = AcknowledgementReceipt::where('pdf_path', $path)
                ->with('asset')
                ->first();
            if ($receipt) {
                return 'custody-receipt-' . $receipt->asset->asset_code . '.pdf';
            }
        }

        if (str_starts_with($path, 'documents/jevs/')) {
            $jev = Jev::where('pdf_path', $path)->first();
            if ($jev) {
                return 'jev-' . $jev->jev_number . '.pdf';
            }
        }

        if (str_starts_with($path, 'documents/disposals/')) {
            $disposal = Disposal::where('report_pdf_path', $path)
                ->with('asset')
                ->first();
            if ($disposal) {
                return 'disposal-report-' . $disposal->asset->asset_code . '.pdf';
            }
        }

        if (str_starts_with($path, 'documents/ics/')) {
            $ics = IcsRecord::where('pdf_path', $path)->first();
            if ($ics) {
                return 'ics-' . $ics->document_number . '.pdf';
            }
        }

        if (str_starts_with($path, 'documents/par/')) {
            $par = ParRecord::where('pdf_path', $path)->first();
            if ($par) {
                return 'par-' . $par->document_number . '.pdf';
            }
        }

        // Fallback — at least give it a .pdf extension
        return basename($path);
    }

    public function store(UploadEvidenceRequest $request, Asset $asset): RedirectResponse
    {
        $this->authorize('view', $asset);

        foreach ($request->file('photos', []) as $file) {
            $path = $file->store("documents/evidence/{$asset->id}", 'local');

            Document::create([
                'attachable_type' => Asset::class,
                'attachable_id' => $asset->id,
                'file_path' => $path,
                'original_name' => $file->getClientOriginalName(),
                'mime_type' => $file->getClientMimeType(),
                'uploaded_by' => $request->user()->id,
                'uploaded_at' => now(),
            ]);

            \App\Models\AssetCaseStatusHistory::create([
                'asset_id'   => $asset->id,
                'status'     => $asset->current_status->value,
                'changed_by' => $request->user()->id,
                'notes'      => '__document_uploaded__:' . ($request->validated('document_type') ?? 'evidence'),
                'changed_at' => now(),
            ]);
        }

        return back()->with('success', 'Evidence photo(s) uploaded.');
    }

    public function storeRequired(
        UploadRequiredDocumentRequest $request,
        Asset $asset,
        AssetLifecycleService $lifecycleService,
    ): RedirectResponse {
        $this->authorize('view', $asset);

        $file = $request->file('file');
        $type = DocumentType::from($request->validated('document_type'));

        $path = $file->store("documents/required/{$asset->id}", 'local');

        $siblingIds = Asset::where('asset_code', $asset->asset_code)->pluck('id');

        if ($type === DocumentType::AapDocument) {
            $aapNumber = $request->validated('aap_number');
            Asset::where('asset_code', $asset->asset_code)
                ->update(['aap_number' => $aapNumber]);
        }

        if ($type === DocumentType::StcpDocument) {
            $stcpNumber = $request->validated('stcp_number');
            Asset::where('asset_code', $asset->asset_code)
                ->update(['stcp_number' => $stcpNumber]);
        }

        if (in_array($type->value, ['confiscation_order', 'forfeiture_order'], true)) {
            Asset::where('asset_code', $asset->asset_code)
                ->update(['confiscation_order_number' => $request->validated('confiscation_order_number')]);
        }

        foreach ($siblingIds as $siblingId) {
            Document::create([
                'attachable_type' => Asset::class,
                'attachable_id'   => $siblingId,
                'document_type'   => $type,
                'file_path'       => $path,
                'original_name'   => $file->getClientOriginalName(),
                'mime_type'       => $file->getClientMimeType(),
                'status'          => DocumentStatus::Pending,
                'uploaded_by'     => $request->user()->id,
                'uploaded_at'     => now(),
            ]);
        }

        Asset::where('asset_code', $asset->asset_code)
            ->whereIn('current_status', [
                AssetStatus::Stored->value,
            ])
            ->get()
            ->each(function ($sibling) use ($lifecycleService, $request) {
                $sibling->refresh();
                // Guard: only transition if still in Stored status after refresh
                if (
                    $sibling->current_status === AssetStatus::Stored &&
                    $sibling->hasAllRequiredDocuments()
                ) {
                    $lifecycleService->transition(
                        $sibling,
                        AssetStatus::DocumentsUploaded,
                        $request->user(),
                        'All required documents uploaded by MES.',
                        'asset.documents_uploaded',
                    );
                }
            });

        return back()->with('success', "{$type->label()} uploaded for review.");
    }

    public function submitForCustodyReview(Asset $asset, AssetLifecycleService $lifecycleService): RedirectResponse
    {
        $this->authorize('view', $asset);

        $lifecycleService->transition(
            $asset,
            AssetStatus::PendingCustodyReview,
            request()->user(),
            'Submitted for custody review by MES.',
            'asset.submitted_for_custody_review',
        );

        return back()->with('success', 'Submitted for custody review.');
    }

    public function verify(
        VerifyDocumentRequest $request,
        Document $document,
        AuditLogService $auditLog,
        NotificationService $notifications,
        ResolveCustodyReview $custodyReview,
    ): RedirectResponse {
        $this->authorize('verify', $document);

        $before = $document->only(['status', 'remarks']);
        $decision = $request->validated('decision');

        $document->update([
            'status'      => $decision,
            'remarks'     => $decision === 'rejected' ? $request->validated('remarks') : null,
            'verified_by' => $request->user()->id,
            'verified_at' => now(),
        ]);

        Document::where('file_path', $document->file_path)
            ->where('id', '!=', $document->id)
            ->update([
                'status'      => $decision,
                'remarks'     => $decision === 'rejected' ? $request->validated('remarks') : null,
                'verified_by' => $request->user()->id,
                'verified_at' => now(),
            ]);

        $auditLog->log(
            $decision === 'verified' ? 'document.verified' : 'document.rejected',
            $document,
            $before,
            $document->fresh()->only(['status', 'remarks']),
            $request->user()->id,
        );

        // If the verified document is the AAP, notify MES Officers who belong
        // to this asset so they know the AAP has been confirmed.
        if (
            $decision === 'verified' &&
            $document->document_type === DocumentType::AapDocument
        ) {
            $asset = $document->attachable;

            if ($asset instanceof Asset) {
                // Reset the review-requested flag so MES can re-notify if needed
                $asset->update(['aap_review_requested' => false]);

                $mesOfficers = User::role('MES Officer')->where('is_active', true)->get();

                foreach ($mesOfficers as $officer) {
                    $notifications->notify(
                        user: $officer,
                        title: 'AAP Document Verified',
                        message: sprintf(
                            'The AAP Scanned Document for Asset %s (AAP No. %s) has been verified by %s.',
                            $asset->asset_code,
                            $asset->aap_number ?? 'N/A',
                            $request->user()->name,
                        ),
                        link: route('assets.show', $asset),
                        type: 'document_verified',
                        assetId: $asset->id,
                    );
                }
            }
        }

        if ($decision === 'verified' && $document->attachable instanceof Asset) {
            $primary = Asset::where('asset_code', $document->attachable->asset_code)
                ->orderBy('id')
                ->first();

            if ($primary->hasAllCustodyDocumentsVerified() && ! $primary->acknowledgementReceipt()->exists()) {
                app(\App\Actions\CreateAsset::class)->issueReceiptFor($primary, $request->user());
            }
        }

        // Rejecting a required document IS the return-to-MES action.
        if ($decision === 'rejected' && $document->attachable instanceof Asset) {
            $primary = Asset::where('asset_code', $document->attachable->asset_code)
                ->orderBy('id')
                ->first();

            $requiredValues = collect($primary->blockingDocumentTypes())->map(fn ($t) => $t->value);
            $type = $document->document_type?->value;

            if ($type
                && $requiredValues->contains($type)
                && $primary->custody_review_status === 'pending'
                && $primary->current_status === AssetStatus::PendingCustodyReview
            ) {
                $custodyReview->returnForRevision(
                    $primary,
                    $request->validated('remarks'),
                    $request->user(),
                );
            }
        }

        return back()->with('success', $decision === 'verified'
            ? 'Document marked as verified.'
            : 'Document rejected and sent back to MES with remarks.');
    }
}