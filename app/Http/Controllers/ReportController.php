<?php

namespace App\Http\Controllers;

use App\Enums\AssetStatus;
use App\Enums\AssetType;
use App\Models\Asset;
use App\Models\AssetCaseStatusHistory;
use App\Models\AssetPiece;
use App\Models\AuditLog;
use App\Services\PdfDocumentService;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Response as HttpResponse;
use Inertia\Inertia;
use Inertia\Response;
use Symfony\Component\HttpFoundation\StreamedResponse;
use App\Models\Incident;
use App\Enums\AssetMode;
use App\Enums\Municipality;
use Closure;

class ReportController extends Controller
{
    public function index(Request $request): Response
    {
        $this->authorize('viewAny', Asset::class);

        $baseQuery = Asset::query();

        $trendMonths = (int) $request->integer('months', 6);
        if (! in_array($trendMonths, [3, 6, 12], true)) {
            $trendMonths = 6;
        }

        $mapMonth = $request->input('map_month', 'all');
        $mapYear  = $request->input('map_year', 'all');
        $chartMonth = $request->input('month', 'all');
        $chartYear  = $request->input('year', 'all');

        $chartQuery = Asset::query();
        if ($chartYear !== 'all' && $chartYear !== null && $chartYear !== '') {
            $chartQuery->whereYear('created_at', (int) $chartYear);
        }
        if ($chartMonth !== 'all' && $chartMonth !== null && $chartMonth !== '') {
            $chartQuery->whereMonth('created_at', (int) $chartMonth + 1);
        }

        $typeLabels = collect(AssetType::cases())->mapWithKeys(
            fn ($t) => [$t->value => $t->label()]
        );

        $recentActivity = AssetCaseStatusHistory::query()
            ->where('event_type', 'status_change')
            ->with(['asset', 'changedBy'])
            ->latest('changed_at')
            ->limit(10)
            ->get();

        $statusLabels = collect(AssetStatus::cases())->mapWithKeys(
            fn ($s) => [$s->value => $s->label()]
        );

        $incidentLocations = Incident::query()
            ->whereNotNull('coordinates')
            ->withCount('assets')
            ->latest('date_of_apprehension')
            ->limit(300)
            ->get(['id', 'incident_code', 'coordinates', 'place_of_apprehension', 'date_of_apprehension', 'has_claimant'])
            ->map(fn (Incident $incident) => [
                'id'                    => $incident->id,
                'incident_code'         => $incident->incident_code,
                'coordinates'           => $incident->coordinates,
                'place_of_apprehension' => $incident->place_of_apprehension,
                'date_of_apprehension'  => $incident->date_of_apprehension?->toDateString(),
                'is_abandoned'          => !$incident->has_claimant,
                'asset_count'           => $incident->assets_count,
                'asset_ids'             => $incident->assets->pluck('id'),
                'asset_types'           => $incident->assets->pluck('type')->map(fn ($t) => $t->value)->unique()->values(),
            ]);

        $availableChartYears = Asset::query()
            ->pluck('created_at')
            ->map(fn ($date) => $date->year)
            ->unique()
            ->sortDesc()
            ->values();

        return Inertia::render('Reports/Index', [
            'summary' => $this->buildPieceSummary(),
            'byType' => (clone $chartQuery)
                ->selectRaw('type, count(*) as count')
                ->groupBy('type')
                ->get()
                ->map(fn ($row) => [
                    'type'  => $row->type instanceof AssetType ? $row->type->value : $row->type,
                    'label' => $typeLabels[$row->type instanceof AssetType ? $row->type->value : $row->type] ?? $row->type,
                    'count' => $row->count,
                ]),
            'byMunicipality' => (clone $chartQuery)
                ->selectRaw('municipality_of_origin, count(*) as count')
                ->groupBy('municipality_of_origin')
                ->orderByDesc('count')
                ->limit(10)
                ->get(),
            'trends'              => $this->buildMonthlyTrends($baseQuery, $trendMonths),
            'mapFilters' => ['month' => $mapMonth, 'year' => $mapYear],
            'trendMonths'         => $trendMonths,
            'chartFilters'        => ['month' => $chartMonth, 'year' => $chartYear],
            'availableChartYears' => $availableChartYears,
            'typeLabels'          => $typeLabels,
            'statusLabels'        => $statusLabels,
            'recentActivity'      => $recentActivity,
            'incidentLocations'   => $incidentLocations,
            'can' => [
                'export'             => $request->user()?->can('reports.export') ?? false,
                'viewAudit'          => $request->user()?->can('viewAny', AuditLog::class) ?? false,
                'viewDonations'      => $request->user()?->can('viewAny', \App\Models\Disposal::class) ?? false,
                'viewAttributeTable' => $this->canViewAttributeTable($request),
            ],
        ]);
    }

    private function buildMonthlyTrends(Builder $baseQuery, int $months): array
    {
        $start = now()->subMonths($months - 1)->startOfMonth();

        $assets = (clone $baseQuery)
            ->where('created_at', '>=', $start)
            ->get(['created_at', 'type']);

        $buckets = [];
        for ($i = 0; $i < $months; $i++) {
            $period       = $start->copy()->addMonths($i);
            $key          = $period->format('Y-m');
            $buckets[$key] = [
                'key'       => $key,
                'month'     => $period->format('M Y'),
                'log'       => 0,
                'equipment' => 0,
                'vehicle'   => 0,
                'total'     => 0,
            ];
        }

        foreach ($assets as $asset) {
            $key = $asset->created_at->format('Y-m');

            if (! isset($buckets[$key])) {
                continue;
            }

            $type = $asset->type instanceof AssetType ? $asset->type->value : $asset->type;

            if (isset($buckets[$key][$type])) {
                $buckets[$key][$type]++;
            }

            $buckets[$key]['total']++;
        }

        return array_values($buckets);
    }
    
    private function buildPieceSummary(): array
    {
        $terminal = AssetStatus::terminalValues();

        return [
            'total'       => $this->countAllPieces(),
            'disposed'    => $this->countDisposedPieces(),
            'inStorage'   => $this->countUndisposedPieces(
                fn ($q) => $q->whereNotIn('current_status', $terminal)
            ),
            'forDisposal' => $this->countUndisposedPieces(
                fn ($q) => $q->where('current_status', AssetStatus::ForDisposal)
            ),
            'underTrial'  => $this->countUndisposedPieces(
                fn ($q) => $q->where('current_status', AssetStatus::UnderTrial)
            ),
        ];
    }

    private function countAllPieces(): int
    {
        $rows   = AssetPiece::query()->count();
        $legacy = (int) Asset::query()->withoutPieces()
            ->sum(DB::raw('COALESCE(quantity, 1)'));

        return $rows + $legacy;
    }

    private function countDisposedPieces(): int
    {
        $rows   = AssetPiece::query()->disposed()->count();
        $legacy = (int) Asset::query()->withoutPieces()
            ->sum(DB::raw($this->legacyDisposedSql()));

        return $rows + $legacy;
    }

    private function countUndisposedPieces(Closure $assetScope): int
    {
        $rows = AssetPiece::query()
            ->whereHas('asset', $assetScope)
            ->undisposed()
            ->count();

        $legacyQuery = Asset::query()->withoutPieces();
        $assetScope($legacyQuery);

        $legacy = (int) $legacyQuery->sum(
            DB::raw('COALESCE(quantity, 1) - (' . $this->legacyDisposedSql() . ')')
        );

        return $rows + $legacy;
    }

    private function legacyDisposedSql(): string
    {
        return 'CASE WHEN COALESCE(disposed_quantity, 0) > COALESCE(quantity, 1)
                    THEN COALESCE(quantity, 1)
                    ELSE COALESCE(disposed_quantity, 0) END';
    }

    public function inventory(Request $request): StreamedResponse
    {
        abort_unless($request->user()?->can('reports.export'), 403);

        $assets = Asset::with(['creator', 'acknowledgementReceipt'])->get();

        $headers = [
            'Content-Type'        => 'text/csv',
            'Content-Disposition' => 'attachment; filename="inventory-'.now()->format('Y-m-d').'.csv"',
        ];

        return HttpResponse::stream(function () use ($assets) {
            $handle = fopen('php://output', 'w');
            fputcsv($handle, [
                'Asset Code', 'Type', 'Species', 'Municipality', 'Status', 'Mode', 'Created At',
            ]);

            foreach ($assets as $asset) {
                fputcsv($handle, array_map(fn ($v) => $this->csvSafe($v), [
                    $asset->asset_code,
                    $asset->type->label(),
                    $asset->species,
                    $asset->municipality_of_origin,
                    $asset->current_status->label(),
                    $asset->mode->label(),
                    $asset->created_at->toDateTimeString(),
                ]));
            }

            fclose($handle);
        }, 200, $headers);
    }

    public function compliance(Request $request, PdfDocumentService $pdfService): \Illuminate\Http\Response
    {
        abort_unless($request->user()?->can('reports.export'), 403);

        $data = [
            'generatedAt'    => now(),
            'byMunicipality' => Asset::query()
                ->selectRaw('municipality_of_origin, count(*) as count')
                ->groupBy('municipality_of_origin')
                ->orderBy('municipality_of_origin')
                ->get(),
            'byType' => Asset::query()
                ->selectRaw('type, count(*) as count')
                ->groupBy('type')
                ->get()
                ->map(fn ($row) => [
                    'type'  => $row->type->label(),
                    'count' => $row->count,
                ]),
            'byStatus' => Asset::query()
                ->selectRaw('current_status, count(*) as count')
                ->groupBy('current_status')
                ->get()
                ->map(fn ($row) => [
                    'status' => $row->current_status->label(),
                    'count'  => $row->count,
                ]),
        ];

        $path    = $pdfService->generateComplianceReport($data);
        $content = \Illuminate\Support\Facades\Storage::disk('local')->get($path);

        return response($content, 200, [
            'Content-Type'        => 'application/pdf',
            'Content-Disposition' => 'attachment; filename="compliance-report-'.now()->format('Y-m-d').'.pdf"',
        ]);
    }

    public function auditLogs(Request $request): Response
    {
        $this->authorize('viewAny', AuditLog::class);
 
        $search   = trim((string) $request->input('search', ''));
        $dateFrom = $request->input('date_from');
        $dateTo   = $request->input('date_to');
 
        $query = AuditLog::query()
            ->with('user')
            ->latest('created_at');
 
        if ($search !== '') {
            $query->where(function ($q) use ($search) {
                $q->where('action', 'like', "%{$search}%")
                ->orWhere('ip_address', 'like', "%{$search}%")
                ->orWhereHas('user', fn ($u) => $u->where('name', 'like', "%{$search}%"))
                ->orWhere('model_type', 'like', "%{$search}%");
            });
        }
 
        if ($dateFrom) {
            $query->whereDate('created_at', '>=', $dateFrom);
        }
 
        if ($dateTo) {
            $query->whereDate('created_at', '<=', $dateTo);
        }
 
        $logs = $query->paginate(25)->withQueryString();
 
        return Inertia::render('Reports/AuditLogs', [
            'logs'    => $logs,
            'filters' => [
                'search'    => $search,
                'date_from' => $dateFrom ?? '',
                'date_to'   => $dateTo   ?? '',
            ],
        ]);
    }

    public function auditLogsExport(Request $request): StreamedResponse
    {
        $this->authorize('viewAny', AuditLog::class);
 
        $search   = trim((string) $request->input('search', ''));
        $dateFrom = $request->input('date_from');
        $dateTo   = $request->input('date_to');
 
        $query = AuditLog::query()
            ->with('user')
            ->latest('created_at');
 
        if ($search !== '') {
            $query->where(function ($q) use ($search) {
                $q->where('action', 'like', "%{$search}%")
                  ->orWhere('ip_address', 'like', "%{$search}%")
                  ->orWhereHas('user', fn ($u) => $u->where('name', 'like', "%{$search}%"))
                  ->orWhere('model_type', 'like', "%{$search}%");
            });
        }
 
        if ($dateFrom) {
            $query->whereDate('created_at', '>=', $dateFrom);
        }
 
        if ($dateTo) {
            $query->whereDate('created_at', '<=', $dateTo);
        }
 
        $filename = 'audit-logs-' . now()->format('Y-m-d') . '.csv';
 
        return HttpResponse::stream(function () use ($query) {
            $handle = fopen('php://output', 'w');
 
            fputcsv($handle, ['Date/Time', 'User', 'Action', 'Model', 'Model ID', 'IP Address']);
 
            $query->chunk(500, function ($logs) use ($handle) {
                foreach ($logs as $log) {
                    $shortModel = $log->model_type
                        ? (class_basename($log->model_type))
                        : '';
 
                    fputcsv($handle, array_map(fn ($v) => $this->csvSafe($v), [
                        $log->created_at->toDateTimeString(),
                        $log->user?->name ?? 'System',
                        $log->action,
                        $shortModel,
                        $log->model_id ?? '',
                        $log->ip_address ?? '',
                    ]));
                }
            });
 
            fclose($handle);
        }, 200, [
            'Content-Type'        => 'text/csv',
            'Content-Disposition' => "attachment; filename=\"{$filename}\"",
        ]);
    }

    public function donations(Request $request): Response
    {
        $this->authorize('viewAny', \App\Models\Disposal::class);

        $status = $request->input('status', 'all');
        if (! in_array($status, ['all', 'awaiting_jev_out', 'awaiting_upload', 'awaiting_release', 'released'], true)) {
            $status = 'all';
        }

        $search = trim((string) $request->input('search', ''));

        $query = \App\Models\Donation::query()
            ->with([
                'disposals:id,donation_id,asset_id,disposal_type,quantity,volume_bd_ft,details,processed_at,processed_by',
                'disposals.asset:id,asset_code,aap_number,species,type,description,equipment_type,vehicle_type,plate_number,quantity_unit,length,width,height,volume_cu_m',
                'disposals.pieces' => fn ($q) => $q->select([
                    'id', 'asset_id', 'disposal_id', 'piece_number', 'species',
                    'equipment_type', 'vehicle_type', 'description',
                    'length', 'width', 'height', 'volume_bd_ft', 'volume_cu_m',
                    'plate_number', 'serial_number',
                ]),
                'disposals.disposalJev',
                'disposals.processedBy:id,name',
            ])
            ->whereHas('disposals', fn ($q) => $q->where('disposal_type', 'donation'));
            
        if ($search !== '') {
            // Accept "DON-0001", "don0001" or just "1"
            $idPart = preg_replace('/^don-?/i', '', $search);

            $query->where(function ($q) use ($search, $idPart) {
                $q->where('requester_name', 'like', "%{$search}%")
                    ->orWhere('agency_name', 'like', "%{$search}%")
                    ->orWhereHas('disposals.asset', fn ($a) => $a->where('asset_code', 'like', "%{$search}%"))
                    ->when(ctype_digit($idPart), fn ($q2) => $q2->orWhere('id', (int) $idPart));
            });
        }

        match ($status) {
            'awaiting_jev_out' => $query->whereHas('disposals', fn ($d) => $d->whereDoesntHave('disposalJev')),
            'awaiting_upload'  => $query->whereHas('disposals.disposalJev', fn ($j) => $j->whereNull('uploaded_at')),
            'awaiting_release' => $query
                ->whereHas('disposals.disposalJev', fn ($j) => $j->whereNotNull('uploaded_at'))
                ->whereNull('released_at'),
            'released' => $query->whereNotNull('released_at'),
            default    => null,
        };

        $donations = $query->latest('id')->paginate(20)->withQueryString();

        return Inertia::render('Reports/Donations', [
            'donations' => $donations,
            'filters'   => ['status' => $status, 'search' => $search],
            'can'       => [
                'releaseDonation' => $request->user()?->can('create', \App\Models\Disposal::class) ?? false,
            ],
        ]);
    }

    public function donationDocument(\App\Models\Donation $donation, string $type)
    {
        $this->authorize('viewAny', \App\Models\Disposal::class);

        $columns = [
            'deed-of-donation' => 'deed_of_donation_path',
            'waybill'          => 'waybill_pdf_path',
            'release-order'    => 'release_order_pdf_path',
            'release-photo'    => 'release_photo_path',
        ];

        abort_unless(isset($columns[$type]), 404);

        $path = $donation->{$columns[$type]};
        $disk = \Illuminate\Support\Facades\Storage::disk('local');

        abort_unless($path && $disk->exists($path), 404);

        $filename = sprintf(
            'DON-%04d-%s.%s',
            $donation->id,
            $type,
            pathinfo($path, PATHINFO_EXTENSION) ?: 'file',
        );

        return $disk->response($path, $filename);
    }

    private const ATTRIBUTE_TABLE_ROLE = 'System Admin';

    protected function canViewAttributeTable(Request $request): bool
    {
        return $request->user()?->hasRole(self::ATTRIBUTE_TABLE_ROLE) ?? false;
    }

    protected function authorizeAttributeTable(Request $request): void
    {
        abort_unless($this->canViewAttributeTable($request), 403);
    }

    public function attributeTable(Request $request): Response
    {
        $this->authorizeAttributeTable($request);
        $this->authorize('viewAny', Asset::class);

        return Inertia::render('Reports/AttributeTable', $this->resolveAttributeTableData($request));
    }

    public function attributeTableData(Request $request): \Illuminate\Http\JsonResponse
    {
        $this->authorizeAttributeTable($request);
        $this->authorize('viewAny', Asset::class);

        return response()->json($this->resolveAttributeTableData($request));
    }

    protected function resolveAttributeTableData(Request $request): array
    {
        $columns      = $this->attributeColumns();
        $clauses      = $this->parseClauses($request->input('clauses', []), $columns);
        $combinator   = $request->input('combinator') === 'or' ? 'or' : 'and';

        $sortColumn = $request->input('sort', 'asset_id');
        if (! array_key_exists($sortColumn, $columns)) {
            $sortColumn = 'asset_id';
        }
        $sortDirection = $request->input('direction') === 'asc' ? 'asc' : 'desc';

        $assets = $this->buildAttributeQuery($clauses, $combinator)
            ->orderBy($sortColumn, $sortDirection)
            ->paginate(50)
            ->withQueryString();

        return [
            'assets'      => $assets,
            'columns'     => array_values($columns),
            'filters'     => [
                'clauses'   => $clauses,
                'combinator' => $combinator,
                'sort'      => $sortColumn,
                'direction' => $sortDirection,
            ],
            'resultCount' => $assets->total(),
        ];
    }

    public function attributeTableExport(Request $request): StreamedResponse
    {
        $this->authorizeAttributeTable($request);
        $this->authorize('viewAny', Asset::class);
        abort_unless($request->user()?->can('reports.export'), 403);

        $columns    = $this->attributeColumns();
        $clauses    = $this->parseClauses($request->input('clauses', []), $columns);
        $combinator = $request->input('combinator') === 'or' ? 'or' : 'and';

        $rows = $this->buildAttributeQuery($clauses, $combinator)->orderBy('asset_id')->get();

        $headers = [
            'Content-Type'        => 'text/csv',
            'Content-Disposition' => 'attachment; filename="attribute-table-'.now()->format('Y-m-d').'.csv"',
        ];

        return HttpResponse::stream(function () use ($rows, $columns) {
            $handle = fopen('php://output', 'w');
            fputcsv($handle, array_map(fn ($c) => $c['label'], $columns));

            foreach ($rows as $row) {
                fputcsv($handle, array_map(function ($key) use ($row) {
                    $value = $row->{$key};
                    if (is_bool($value)) return $value ? 'Yes' : 'No';
                    if ($value instanceof \Illuminate\Support\Carbon) return $value->toDateTimeString();
                    if (is_object($value) && method_exists($value, 'value')) return $this->csvSafe($value->value);
                    return $this->csvSafe($value);
                }, array_keys($columns)));
            }

            fclose($handle);
        }, 200, $headers);
    }

    /**
     * Whitelisted column definitions.
     *
     * Piece-level fields (species, description, dimensions, volume, value,
     * plate_number) come from asset_pieces when the asset has pieces;
     * asset-level fields (asset_code, type, mode, status, etc.) are always
     * sourced from the assets table.
     *
     * Column keys must match the aliased SELECT columns produced by
     * buildAttributeQuery() so sorting and filtering work correctly.
     */
    protected function attributeColumns(): array
    {
        return [
            // ── Asset-level identity ──────────────────────────────────────
            'asset_id' => ['key' => 'asset_id', 'label' => 'ID', 'type' => 'number'],
            'asset_code' => ['key' => 'asset_code', 'label' => 'Asset Code', 'type' => 'text'],
            'piece_number' => ['key' => 'piece_number', 'label' => 'Piece #', 'type' => 'number'],
            'aap_number' => ['key' => 'aap_number', 'label' => 'AAP No.', 'type' => 'text'],
            'type' => [
                'key'  => 'type',
                'label' => 'Type',
                'type' => 'select',
                'options' => collect(AssetType::cases())->map(fn ($t) => ['value' => $t->value, 'label' => $t->label()]),
            ],
            // ── Piece-level measurement fields ────────────────────────────
            'species' => ['key' => 'species', 'label' => 'Species (Log)', 'type' => 'text'],
            'equipment_type' => ['key' => 'equipment_type', 'label' => 'Equipment Type', 'type' => 'text'],
            'vehicle_type' => ['key' => 'vehicle_type', 'label' => 'Vehicle Type', 'type' => 'text'],
            'description' => ['key' => 'description', 'label' => 'Description', 'type' => 'text'],
            'quantity' => ['key' => 'quantity', 'label' => 'Quantity', 'type' => 'number'],
            'quantity_unit' => ['key' => 'quantity_unit', 'label' => 'Unit', 'type' => 'text'],
            'disposed_quantity' => ['key' => 'disposed_quantity', 'label' => 'Disposed Qty', 'type' => 'number'],
            'length' => ['key' => 'length', 'label' => 'Length', 'type' => 'number'],
            'width'  => ['key' => 'width',  'label' => 'Width',  'type' => 'number'],
            'height' => ['key' => 'height', 'label' => 'Height', 'type' => 'number'],
            'volume_bd_ft' => ['key' => 'volume_bd_ft', 'label' => 'Volume (bd.ft)', 'type' => 'number'],
            'volume_cu_m'  => ['key' => 'volume_cu_m',  'label' => 'Volume (cu.m)',  'type' => 'number'],
            'estimated_value' => ['key' => 'estimated_value', 'label' => 'Estimated Value', 'type' => 'number'],
            'plate_number' => ['key' => 'plate_number', 'label' => 'Plate Number', 'type' => 'text'],
            'serial_number' => ['key' => 'serial_number', 'label' => 'Serial Number', 'type' => 'text'],
            // ── Asset-level context ───────────────────────────────────────
            'municipality_of_origin' => [
                'key'  => 'municipality_of_origin',
                'label' => 'Municipality',
                'type' => 'select',
                'options' => collect(Municipality::cases())->map(fn ($m) => ['value' => $m->value, 'label' => $m->value]),
            ],
            'location_apprehended' => ['key' => 'location_apprehended', 'label' => 'Location Apprehended', 'type' => 'text'],
            'apprehending_agency'  => ['key' => 'apprehending_agency',  'label' => 'Apprehending Agency',  'type' => 'text'],
            'mode' => [
                'key'  => 'mode',
                'label' => 'Mode',
                'type' => 'select',
                'options' => collect(AssetMode::cases())->map(fn ($m) => ['value' => $m->value, 'label' => $m->label()]),
            ],
            'has_ongoing_case' => ['key' => 'has_ongoing_case', 'label' => 'Ongoing Case', 'type' => 'boolean'],
            'has_confiscation_order' => ['key' => 'has_confiscation_order', 'label' => 'Confiscation Order', 'type' => 'boolean'],
            'current_status' => [
                'key'  => 'current_status',
                'label' => 'Status',
                'type' => 'select',
                'options' => collect(AssetStatus::cases())->map(fn ($s) => ['value' => $s->value, 'label' => $s->label()]),
            ],
            'case_number'       => ['key' => 'case_number',       'label' => 'Case Number',       'type' => 'text'],
            'charge'            => ['key' => 'charge',            'label' => 'Charge / Offense',   'type' => 'text'],
            'court_branch'      => ['key' => 'court_branch',      'label' => 'Court / Branch',     'type' => 'text'],
            'next_hearing_date' => ['key' => 'next_hearing_date', 'label' => 'Next Hearing Date',  'type' => 'date'],
            'appeal_deadline'   => ['key' => 'appeal_deadline',   'label' => 'Appeal Deadline',    'type' => 'date'],
            'created_at'        => ['key' => 'created_at',        'label' => 'Date Created',       'type' => 'date'],
        ];
    }

    protected function operatorsFor(string $type): array
    {
        return match ($type) {
            'number'  => ['eq', 'neq', 'gt', 'lt', 'gte', 'lte', 'null', 'not_null'],
            'date'    => ['eq', 'gt', 'lt', 'gte', 'lte', 'null', 'not_null'],
            'boolean' => ['eq'],
            'select'  => ['eq', 'neq', 'null', 'not_null'],
            default   => ['eq', 'neq', 'contains', 'starts_with', 'null', 'not_null'],
        };
    }

    protected function parseClauses(mixed $rawClauses, array $columns): array
    {
        if (! is_array($rawClauses)) {
            return [];
        }

        $clauses = [];

        foreach ($rawClauses as $raw) {
            if (! is_array($raw)) continue;

            $field    = $raw['field']    ?? null;
            $operator = $raw['operator'] ?? null;
            $value    = $raw['value']    ?? null;

            if (! isset($columns[$field])) continue;
            if (! in_array($operator, $this->operatorsFor($columns[$field]['type']), true)) continue;
            if (! in_array($operator, ['null', 'not_null'], true) && ($value === null || $value === '')) continue;

            $clauses[] = ['field' => $field, 'operator' => $operator, 'value' => $value];
        }

        return $clauses;
    }

    /**
     * Build a unified flat query that returns one row per piece for assets
     * that have pieces, and one row per asset for assets without pieces.
     *
     * Both branches SELECT the same aliased columns so they can be paginated
     * and sorted uniformly. Piece-level fields (species, description,
     * dimensions, volume, estimated_value, plate_number) come from
     * asset_pieces in the first branch and from assets in the second.
     *
     * Filtering clauses are applied to the merged result via a wrapping
     * subquery so WHERE conditions work across both branches.
     */
    protected function buildAttributeQuery(array $clauses, string $combinator): \Illuminate\Database\Query\Builder
    {
        // Case columns come from incident_cases. Assets without an incident
        // still use their own columns. Several cases are comma-joined, and the
        // hearing date shown is the earliest one.
        $isPgsql = DB::connection()->getDriverName() === 'pgsql';
        $joined  = fn (string $col) => $isPgsql ? "STRING_AGG(c.{$col}, ',')" : "GROUP_CONCAT(c.{$col})";
        $fromCases = fn (string $expr, string $fallback, string $alias) => "
            CASE WHEN a.incident_id IS NULL THEN {$fallback}
                 ELSE (SELECT {$expr} FROM incident_cases c WHERE c.incident_id = a.incident_id)
            END AS {$alias}";

        $caseCols = implode(',', [
            $fromCases($joined('case_number'), 'a.case_number', 'case_number'),
            $fromCases($joined('charge'), 'NULL', 'charge'),
            $fromCases($joined('court_branch'), 'a.court_branch', 'court_branch'),
            $fromCases('MIN(c.next_hearing_date)', 'a.next_hearing_date', 'next_hearing_date'),
        ]);

        $assetCols = '
            a.id            AS asset_id,
            a.asset_code,
            a.aap_number,
            a.type,
            a.quantity,
            a.quantity_unit,
            a.disposed_quantity,
            a.municipality_of_origin,
            a.location_apprehended,
            a.apprehending_agency,
            a.mode,
            a.has_ongoing_case,
            a.has_confiscation_order,
            a.current_status,
            a.appeal_deadline,
            a.created_at,
        ' . $caseCols;

        // Branch 1: assets that HAVE pieces — one row per piece
        $withPieces = DB::table('asset_pieces AS p')
            ->join('assets AS a', 'a.id', '=', 'p.asset_id')
            ->whereExists(function ($sub) {
                $sub->select(DB::raw(1))
                    ->from('asset_pieces')
                    ->whereColumn('asset_pieces.asset_id', 'a.id');
            })
            ->selectRaw("
                p.piece_number,
                p.species,
                p.equipment_type,
                p.vehicle_type,
                p.description,
                p.length,
                p.width,
                p.height,
                p.volume_bd_ft,
                p.volume_cu_m,
                p.estimated_value,
                p.plate_number,
                p.serial_number,
                {$assetCols}
            ");

        // Branch 2: assets that have NO pieces — one row per asset
        $withoutPieces = DB::table('assets AS a')
            ->whereNotExists(function ($sub) {
                $sub->select(DB::raw(1))
                    ->from('asset_pieces')
                    ->whereColumn('asset_pieces.asset_id', 'a.id');
            })
            ->selectRaw("
                NULL        AS piece_number,
                a.species,
                NULL        AS equipment_type,
                NULL        AS vehicle_type,
                a.description,
                a.length,
                a.width,
                a.height,
                a.volume_bd_ft,
                a.volume_cu_m,
                a.estimated_value,
                a.plate_number,
                NULL        AS serial_number,
                {$assetCols}
            ");

        // UNION both branches into a single flat result set
        $union = $withPieces->unionAll($withoutPieces);

        // Wrap in a subquery so we can apply WHERE clauses and ORDER BY
        $query = DB::table(DB::raw("({$union->toSql()}) AS rows"))
            ->mergeBindings($union);

        // Apply filter clauses
        if (! empty($clauses)) {
            $query->where(function ($q) use ($clauses, $combinator) {
                foreach ($clauses as $i => $clause) {
                    $boolean = $i === 0 ? 'and' : $combinator;
                    $q->where(function ($inner) use ($clause) {
                        $this->applyClauseRaw($inner, $clause);
                    }, null, null, $boolean);
                }
            });
        }

        return $query;
    }

    /**
     * Apply a single filter clause to the raw DB query builder (not Eloquent).
     * Column names here reference the aliased columns from buildAttributeQuery().
     */
    protected function applyClauseRaw(\Illuminate\Database\Query\Builder $query, array $clause): void
    {
        $field    = $clause['field'];
        $operator = $clause['operator'];
        $value    = $clause['value'];

        // Remap 'id' filter key → 'asset_id' alias used in the subquery
        if ($field === 'id') {
            $field = 'asset_id';
        }

        match ($operator) {
            'eq'          => $query->where($field, '=', $this->castBoolIfNeeded($field, $value)),
            'neq'         => $query->where($field, '!=', $this->castBoolIfNeeded($field, $value)),
            'gt'          => $query->where($field, '>', $value),
            'lt'          => $query->where($field, '<', $value),
            'gte'         => $query->where($field, '>=', $value),
            'lte'         => $query->where($field, '<=', $value),
            'contains'    => $query->where($field, 'like', "%{$value}%"),
            'starts_with' => $query->where($field, 'like', "{$value}%"),
            'null'        => $query->whereNull($field),
            'not_null'    => $query->whereNotNull($field),
            default       => null,
        };
    }

    protected function castBoolIfNeeded(string $field, mixed $value): mixed
    {
        if (in_array($field, ['has_ongoing_case', 'has_confiscation_order'], true)) {
            return filter_var($value, FILTER_VALIDATE_BOOLEAN);
        }

        return $value;
    }

    protected function csvSafe(mixed $value): mixed
    {
        if (! is_string($value) || is_numeric($value)) {
            return $value;
        }

        return preg_match('/^\s*[=+\-@]/', $value) === 1 ? "'".$value : $value;
    }
}