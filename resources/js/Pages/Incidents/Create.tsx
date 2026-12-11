import AuthenticatedLayout from '@/Layouts/AuthenticatedLayout';
import InputError from '@/Components/InputError';
import Modal from '@/Components/Modal';
import { Button } from '@/Components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/Components/ui/card';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/Components/ui/tooltip';
import { Input } from '@/Components/ui/input';
import { Label } from '@/Components/ui/label';
import { Head, useForm } from '@inertiajs/react';
import { useEffect, useMemo, useState } from 'react';
import { Plus, Shield, Trash2, Truck, X, Copy, Calculator, Info } from 'lucide-react';
import CoordinatesPickerModal from '@/Components/shared/CoordinatesPickerModal';
import { IncidentLocationMap } from '@/Components/shared/IncidentLocationMap';
import MultiStepWizard from '@/Components/shared/MultiStepWizard';
import { CaseListFields, emptyCase, type CaseRow } from '@/Components/shared/CaseListFields';
import { MONTH_NAMES, buildRateMap, periodFromDate, resolveRate } from '@/lib/marketPrice';
import { formatTime } from '@/lib/time';
import { todayLocal, formatDob } from '@/lib/dob';

// ── Types ────────────────────────────────────────────────────────────────────

interface Option { value: string; label: string; }
interface MarketPriceEntry { species: string; year: number; month: number; price_per_bd_ft: string; }

interface CreateProps {
    types: Option[];
    modes: Option[];
    municipalities: Option[];
    barangaysByMunicipality: Record<string, string[]>;
    nextAssetSequence: number;
    marketPrices: MarketPriceEntry[];
}

interface PieceRow {
    species: string;
    quantity: string;
    equipment_type: string;
    vehicle_type: string;
    speciesIsOther: boolean;
    description: string;
    length: string;
    width: string;
    height: string;
    volume_bd_ft: string;
    volume_cu_m: string;
    estimated_value_manual: boolean;
    estimated_value: string;
    estimated_value_auto: boolean;
    plate_number: string;
    serial_number: string;
}

interface ClaimantRow { name: string; address: string; date_of_birth: string; id_type: string; id_number: string; id_type_other: boolean; }

const MAX_CLAIMANTS = 20;

function emptyClaimant(): ClaimantRow {
    return { name: '', address: '', date_of_birth: '', id_type: '', id_number: '', id_type_other: false };
}

interface AssetRow {
    type: string;
    apprehending_agency: string;
    municipality_of_origin: string;
    location_apprehended: string;
    mode: string;
    pieces: PieceRow[];
}

// ── Constants ────────────────────────────────────────────────────────────────

const SPECIES_OPTIONS = [
    'Narra','Coco Lumber','Mahogany','Molave','Yakal','Ipil',
    'Kamagong','Tanguile','Lauan','Apitong','Gmelina','Falcata','Bamboo','Others',
];
const EQUIPMENT_OPTIONS = [
    'Chainsaw','Power Saw','Handheld Circular Saw','Winch / Cable Puller',
    'Hand Tools (Axe, Bolo, Wedge)','Others',
];
const BD_FT_TO_CU_M = 0.002359737;
const MAX_PIECE_QUANTITY = 500;
const MAX_PIECES_PER_INCIDENT = 1000;

function parseQuantity(q: string): number {
    const n = Number(q);
    return Number.isInteger(n) && n >= 1 ? n : 0;
}
function pieceQty(p: PieceRow): number { return parseQuantity(p.quantity) || 1; }
function quantityAllowed(type: string, p: PieceRow): boolean {
    if (type === 'vehicle') return false;
    if (type === 'equipment') return p.serial_number.trim() === '';
    return true;
}
function pieceRange(pieces: PieceRow[], index: number): string {
    const start = pieces.slice(0, index).reduce((s, p) => s + pieceQty(p), 0) + 1;
    const qty = pieceQty(pieces[index]);
    return qty > 1 ? `${start}–${start + qty - 1}` : `${start}`;
}
function totalPiecesOf(assets: AssetRow[]): number {
    return assets.reduce((s, a) => s + a.pieces.reduce((t, p) => t + pieceQty(p), 0), 0);
}

function ReviewField({ label, value, mono = false, wide = false }: {
    label: string; value?: string | null; mono?: boolean; wide?: boolean;
}) {
    return (
        <div className={wide ? 'sm:col-span-2' : undefined}>
            <dt className="text-xs text-gray-500">{label}</dt>
            <dd className={`mt-0.5 break-words text-sm text-gray-900 ${mono ? 'font-mono' : ''}`}>
                {value && value.trim() !== '' ? value : <span className="text-gray-400">Not provided</span>}
            </dd>
        </div>
    );
}

// Soft pulsing highlight used to guide the user to the next required field.
const HIGHLIGHT_CSS = `
@keyframes nfPulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(5, 150, 105, 0.45); }
    50%      { box-shadow: 0 0 0 6px rgba(5, 150, 105, 0); }
}
.nf-highlight {
    border-color: #059669 !important;
    animation: nfPulse 1.6s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
    .nf-highlight { animation: none; box-shadow: 0 0 0 3px rgba(5, 150, 105, 0.35); }
}
`;

// ── Valid ID types with optional prefix and placeholder ──────────────────────

interface ValidIdConfig {
    label: string;
    prefix?: string; 
    placeholder?: string; 
}

const VALID_IDS: ValidIdConfig[] = [
    { label: 'PhilSys (National ID)',                         placeholder: '0000-0000-0000-0000' },
    { label: "Driver's License",                              placeholder: 'e.g. N12-34-567890' },
    { label: 'Passport',                                      placeholder: 'e.g. P1234567A' },
    { label: "Voter's ID",                                    placeholder: 'Enter ID number' },
    { label: 'PRC ID',                                        placeholder: 'Enter PRC ID number' },
    { label: 'SSS ID',                                        placeholder: 'Enter SSS number' },
    { label: 'GSIS ID',                                       placeholder: 'Enter GSIS ID number' },
    { label: 'Senior Citizen ID',                             placeholder: 'Enter SC ID number' },
    { label: 'PWD ID',                                        placeholder: 'Enter PWD ID number' },
    { label: 'NBI Clearance',                                 placeholder: 'Enter clearance number' },
    { label: 'Others' },
];

const STEPS = [
    { id: 1, label: 'Intake Mode',       description: 'How the asset reached MES' },
    { id: 2, label: 'Incident Details',  description: 'Location, parties & claimant' },
    { id: 3, label: 'Assets & Pieces',   description: 'Items and measurements' },
    { id: 4, label: 'Review',            description: 'Confirm before recording' },
];

// ── Helpers ──────────────────────────────────────────────────────────────────

const selectClass =
    'flex h-10 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600';

function emptyPieceRow(species = ''): PieceRow {
    return {
        species, quantity: '1', equipment_type: '', vehicle_type: '', speciesIsOther: false,
        description: '', length: '', width: '', height: '',
        volume_bd_ft: '', volume_cu_m: '', estimated_value: '',
        estimated_value_auto: false, plate_number: '', serial_number: '', estimated_value_manual: false,
    };
}

function emptyAssetRow(defaults: { municipality: string; agency: string; mode: string }): AssetRow {
    return {
        type: 'log',
        apprehending_agency: defaults.agency,
        municipality_of_origin: defaults.municipality,
        location_apprehended: defaults.municipality,
        mode: defaults.mode,
        pieces: [emptyPieceRow()],
    };
}

function convertBdFtToCuM(bdFt: string): string {
    const v = parseFloat(bdFt);
    return Number.isNaN(v) || v <= 0 ? '' : (v * BD_FT_TO_CU_M).toFixed(4);
}

function formatWithCommas(raw: string): string {
    if (!raw) return '';
    const [int, dec] = raw.split('.');
    const withCommas = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return dec !== undefined ? `${withCommas}.${dec}` : withCommas;
}

function sanitizeMoney(input: string): string {
    const cleaned = input.replace(/[^\d.]/g, '');
    const [int, ...rest] = cleaned.split('.');
    if (rest.length === 0) return int;
    return `${int}.${rest.join('').slice(0, 2)}`;
}

function calculateBdFt(l: string, w: string, h: string): string {
    const [lv, wv, hv] = [l, w, h].map(parseFloat);
    return [lv, wv, hv].some((v) => Number.isNaN(v) || v <= 0) ? '' : ((lv * wv * hv) / 12).toFixed(2);
}

function speciesFieldLabel(type: string): string {
    if (type === 'vehicle')   return 'Conveyance / Vehicle Type';
    if (type === 'equipment') return 'Equipment Type';
    return 'Species';
}

function speciesFieldPlaceholder(type: string): string {
    if (type === 'vehicle')   return 'e.g. Motorcycle, Tricycle, Habal-habal';
    if (type === 'equipment') return 'e.g. Chainsaw, Power Saw';
    return 'Enter species';
}

function descriptionPlaceholder(type: string): string {
    if (type === 'vehicle')   return 'e.g. color, make/model, condition';
    if (type === 'equipment') return 'e.g. brand, condition, with case';
    return 'e.g. squared, rough-cut, with bark';
}

// ── Main component ────────────────────────────────────────────────────────────

export default function IncidentsCreate({
    types, modes, municipalities, barangaysByMunicipality, nextAssetSequence, marketPrices,
}: CreateProps) {
    const defaultAgency = 'PENRO Catanduanes MES';

    const [step, setStep] = useState(1);
    const [showCoordinatesPicker, setShowCoordinatesPicker] = useState(false);
    const [showConfirmModal, setShowConfirmModal] = useState(false);
    const [addressMunicipality, setAddressMunicipality] = useState('');
    const [addressBarangay, setAddressBarangay] = useState('');
    const [addressPickerIndex, setAddressPickerIndex] = useState<number | null>(null);
    const [coordsMode, setCoordsMode] = useState<'map' | 'manual'>('map');
    const DRAFT_KEY = 'forestrack_incident_draft';
    const [showRestoreDraft, setShowRestoreDraft] = useState(false);
    const [savedDraft, setSavedDraft] = useState<{ data: typeof data; step: number } | null>(null);

    const { data, setData, post, processing, errors, transform } = useForm({
        intake_mode: '',
        date_of_apprehension: '',
        place_of_apprehension: '',
        time_of_apprehension: '',
        barangay: '',
        sitio: '',
        area: '',
        coordinates: '',
        has_claimant: null as boolean | null,
        claimants: [emptyClaimant()] as ClaimantRow[],
        has_ongoing_case: null as boolean | null,
        cases: [emptyCase()] as CaseRow[],
        has_confiscation_order: false as boolean,
        has_confiscation_order_file: null as File | null,
        apprehending_parties: ['PENRO Catanduanes MES'] as string[],
        initial_custodian_name: '',
        date_report_submitted: '',
        assets: [emptyAssetRow({ municipality: '', agency: defaultAgency, mode: '' })] as AssetRow[],
    });

    useEffect(() => {
        try {
            const saved = localStorage.getItem(DRAFT_KEY);
            if (!saved) return;
            const parsed = JSON.parse(saved);
            if (parsed && typeof parsed === 'object') {
                // Ask user if they want to restore
                setShowRestoreDraft(true);
                setSavedDraft(parsed);
            }
        } catch {}
    }, []);

    // Save draft on every data change
    useEffect(() => {
        try {
            localStorage.setItem(DRAFT_KEY, JSON.stringify({ data, step }));
        } catch {}
    }, [data, step]);


    const previewYear = data.date_report_submitted
        ? new Date(data.date_report_submitted).getFullYear() : null;
    const previewPrefix = data.intake_mode === 'turned_over' ? 'TO' : data.intake_mode === 'apprehended' ? 'AP' : null;
    const previewCode = previewYear && previewPrefix
        ? `${previewPrefix}-${previewYear}-${String(nextAssetSequence).padStart(5, '0')}` : null;

    // ── Piece helpers ────────────────────────────────────────────────────────

    const marketPriceMap = useMemo(() => buildRateMap(marketPrices), [marketPrices]);

    const apprehensionPeriod = periodFromDate(data.date_of_apprehension);

    function withPieceAutoEstimate(piece: PieceRow, species: string, period: typeof apprehensionPeriod): PieceRow {
        // Never overwrite something the user typed.
        if (piece.estimated_value_manual) return { ...piece, estimated_value_auto: false };

        // No usable rate: drop a stale auto value, keep manual-entry behavior.
        const dropAuto = (): PieceRow => ({
            ...piece,
            estimated_value: piece.estimated_value_auto ? '' : piece.estimated_value,
            estimated_value_auto: false,
        });

        if (piece.speciesIsOther || !species) return dropAuto();
        const rate = resolveRate(marketPriceMap, species, period);
        const volume = parseFloat(piece.volume_bd_ft);
        if (!rate || Number.isNaN(volume) || volume <= 0) return dropAuto();

        return { ...piece, estimated_value: (volume * rate.price).toFixed(2), estimated_value_auto: true };
    }

    function updatePiece(ai: number, pi: number, fields: Partial<PieceRow>, recompute = false) {
        const nextAssets = [...data.assets];
        const nextPieces = [...nextAssets[ai].pieces];
        let updated = { ...nextPieces[pi], ...fields };
        if (recompute) updated = withPieceAutoEstimate(updated, updated.species, apprehensionPeriod);
        nextPieces[pi] = updated;
        nextAssets[ai] = { ...nextAssets[ai], pieces: nextPieces };
        setData('assets', nextAssets);
    }

    function handlePieceDimensionChange(ai: number, pi: number, field: 'length'|'width'|'height', value: string) {
        const piece  = data.assets[ai].pieces[pi];
        const updated = { ...piece, [field]: value };
        if (data.assets[ai].type === 'log') {
            const bdFt = calculateBdFt(updated.length, updated.width, updated.height);
            updated.volume_bd_ft = bdFt;
            updated.volume_cu_m  = convertBdFtToCuM(bdFt);
            const withEst = withPieceAutoEstimate(updated, updated.species, apprehensionPeriod)
            const nextAssets = [...data.assets];
            const nextPieces = [...nextAssets[ai].pieces];
            nextPieces[pi] = withEst;
            nextAssets[ai] = { ...nextAssets[ai], pieces: nextPieces };
            setData('assets', nextAssets);
            return;
        }
        updatePiece(ai, pi, { [field]: value });
    }

    function handlePieceVolumeBdFtChange(ai: number, pi: number, value: string) {
        updatePiece(ai, pi, { volume_bd_ft: value, volume_cu_m: convertBdFtToCuM(value) }, true);
    }

    function handlePieceSpeciesSelect(ai: number, pi: number, value: string) {
        if (value === 'Others') updatePiece(ai, pi, { species: '', speciesIsOther: true }, true);
        else updatePiece(ai, pi, { species: value, speciesIsOther: false }, true);
    }

    function handlePieceEquipmentSelect(ai: number, pi: number, value: string) {
        if (value === 'Others') updatePiece(ai, pi, { equipment_type: '', speciesIsOther: true });
        else updatePiece(ai, pi, { equipment_type: value, speciesIsOther: false });
    }

    function addPiece(ai: number) {
        const asset = data.assets[ai];
        const last = asset.pieces[asset.pieces.length - 1];
        const inherited = last?.speciesIsOther ? '' : (last?.species ?? '');
        const nextAssets = [...data.assets];
        nextAssets[ai] = { ...nextAssets[ai], pieces: [...asset.pieces, emptyPieceRow(inherited)] };
        setData('assets', nextAssets);
    }

    function removePiece(ai: number, pi: number) {
        if (data.assets[ai].pieces.length === 1) return;
        const nextAssets = [...data.assets];
        nextAssets[ai] = { ...nextAssets[ai], pieces: data.assets[ai].pieces.filter((_, i) => i !== pi) };
        setData('assets', nextAssets);
    }

    function duplicatePiece(ai: number, pi: number) {
        const asset = data.assets[ai];
        const original = asset.pieces[pi];
        const copy: PieceRow = { ...original, estimated_value_auto: false };
        const nextAssets = [...data.assets];
        const nextPieces = [...nextAssets[ai].pieces];
        nextPieces.splice(pi + 1, 0, copy);
        nextAssets[ai] = { ...nextAssets[ai], pieces: nextPieces };
        setData('assets', nextAssets);
    }

    // ── Asset helpers ────────────────────────────────────────────────────────

    function updateAsset(index: number, field: keyof AssetRow, value: string | boolean) {
        const next = [...data.assets];
        next[index] = { ...next[index], [field]: value } as AssetRow;
        if (field === 'type') {
            next[index].pieces = next[index].pieces.map((p) => ({ ...p, quantity: '1' }));
        }
        setData('assets', next);
    }

    function addAssetRow() {
        const usedTypes = data.assets.map((a) => a.type);
        const firstUnused = types.find((t) => !usedTypes.includes(t.value))?.value ?? types[0].value;
        setData('assets', [
            ...data.assets,
            { ...emptyAssetRow({ municipality: data.place_of_apprehension, agency: defaultAgency, mode: data.intake_mode }), type: firstUnused },
        ]);
    }

    function removeAssetRow(index: number) {
        if (data.assets.length === 1) return;
        setData('assets', data.assets.filter((_, i) => i !== index));
    }

    const usedTypes  = (ci: number) => data.assets.filter((_, i) => i !== ci).map((a) => a.type);
    const availableTypes = (ci: number) => types.filter((t) => !usedTypes(ci).includes(t.value));

    // ── Incident-level helpers ───────────────────────────────────────────────

    function updateClaimant(i: number, fields: Partial<ClaimantRow>) {
        setData('claimants', data.claimants.map((c, idx) => (idx === i ? { ...c, ...fields } : c)));
    }
    function addClaimant() {
        if (data.claimants.length >= MAX_CLAIMANTS) return;
        setData('claimants', [...data.claimants, emptyClaimant()]);
    }
    function removeClaimant(i: number) {
        if (data.claimants.length === 1) return;
        setData('claimants', data.claimants.filter((_, idx) => idx !== i));
    }
    function claimantError(i: number, f: string) {
        return (errors as Record<string, string>)[`claimants.${i}.${f}`];
    }

    function handleMunicipalityChange(value: string) {
        setData((prev) => ({
            ...prev,
            place_of_apprehension: value,
            barangay: '',
            assets: prev.assets.map((a) => ({ ...a, municipality_of_origin: value, location_apprehended: value })),
        }));
    }

    function handleIntakeModeChange(value: string) {
        setData((prev) => ({
            ...prev,
            intake_mode: value,
            has_claimant: value === 'turned_over'
                ? false
                : (prev.intake_mode === 'turned_over' ? null : prev.has_claimant),
            claimants: value === 'turned_over' ? [emptyClaimant()] : prev.claimants,
            assets: prev.assets.map((a) => ({ ...a, mode: value })),
        }));
    }

    function handleDateOfApprehensionChange(value: string) {
        setData((prev) => {
            const period = periodFromDate(value);
            return {
                ...prev,
                date_of_apprehension: value,
                assets: prev.assets.map((a) => ({
                    ...a,
                    pieces: a.pieces.map((p) => withPieceAutoEstimate(p, p.species, period)),
                })),
            };
        });
    }

    function addApprehendingParty() { setData('apprehending_parties', [...data.apprehending_parties, '']); }
    function updateApprehendingParty(i: number, v: string) {
        const next = [...data.apprehending_parties]; next[i] = v; setData('apprehending_parties', next);
    }
    function removeApprehendingParty(i: number) {
        if (data.apprehending_parties.length === 1) return;
        setData('apprehending_parties', data.apprehending_parties.filter((_, idx) => idx !== i));
    }

    function handleClaimantToggle(has: boolean) {
        setData((prev) => ({
            ...prev,
            has_claimant: has,
            claimants: has ? prev.claimants : [emptyClaimant()],
        }));
    }

    function labelFor(opts: Option[], value: string) { return opts.find((o) => o.value === value)?.label ?? value; }

    function assetError(i: number, f: string) { return (errors as Record<string,string>)[`assets.${i}.${f}`]; }
    function pieceError(ai: number, pi: number, f: string) { return (errors as Record<string,string>)[`assets.${ai}.pieces.${pi}.${f}`]; }

    // ── Step validation (lightweight, prevents accidental skip) ──────────────

    function canProceedStep1() { return !!data.intake_mode; }
    function canProceedStep2() {
        return !!(
            data.date_of_apprehension &&
            data.date_report_submitted &&
            data.time_of_apprehension &&
            data.barangay &&
            data.place_of_apprehension &&
            data.area &&
            data.coordinates &&
            data.apprehending_parties.some((p) => p.trim() !== '') &&
            (data.intake_mode === 'turned_over' || data.has_ongoing_case !== null) &&
            (data.intake_mode === 'turned_over' ||
            (data.has_claimant !== null &&
                (!data.has_claimant ||
                    (data.claimants.length > 0 &&
                        data.claimants.every((c) => c.name.trim() && c.address.trim() && c.date_of_birth))))) &&
            (!data.has_confiscation_order || !!data.has_confiscation_order_file)
        );
    }
    function canProceedStep3() {
        if (totalPiecesOf(data.assets) > MAX_PIECES_PER_INCIDENT) return false;
        return data.assets.every((a) =>
            a.pieces.every((p) => {
                const q = parseQuantity(p.quantity);
                if (!q || q > MAX_PIECE_QUANTITY) return false;
                if (q > 1 && !quantityAllowed(a.type, p)) return false;
                if (!p.description.trim()) return false;
                if (a.type === 'log')       return p.species && p.volume_bd_ft && p.estimated_value;
                if (a.type === 'vehicle')   return p.vehicle_type && p.plate_number;
                if (a.type === 'equipment') return p.equipment_type;
                return true;
            })
        );
    }

    // ── Guided highlight: returns the key of the NEXT required field ─────────
    // Order here = the order the user is guided through. Returns 'next_btn'
    // once everything required on the current step is filled.

    function getNextTarget(): string {
        if (step === 1) return data.intake_mode ? 'next_btn' : 'intake_mode';

        if (step === 2) {
            const isTurnedOver = data.intake_mode === 'turned_over';
            if (!data.date_of_apprehension)  return 'date_of_apprehension';
            if (!data.time_of_apprehension)  return 'time_of_apprehension';
            if (!data.date_report_submitted) return 'date_report_submitted';
            if (!data.place_of_apprehension) return 'place_of_apprehension';
            if (!data.area)                  return 'area';
            if (!data.barangay)              return 'barangay';
            if (!data.coordinates)            return 'coordinates';
            if (!data.apprehending_parties.some((p) => p.trim() !== '')) return 'apprehending_party';
            if (!isTurnedOver && data.has_claimant === null) return 'claimant_choice';
            if (!isTurnedOver && data.has_claimant) {
                const bad = data.claimants.findIndex((c) => !c.name.trim() || !c.address.trim() || !c.date_of_birth);
                if (bad !== -1) {
                    const c = data.claimants[bad];
                    return !c.name.trim() ? `claimant:${bad}:name`
                        : !c.address.trim() ? `claimant:${bad}:address`
                        : `claimant:${bad}:dob`;
                }
            }
            if (!isTurnedOver && data.has_ongoing_case === null) return 'case_choice';
            if (!isTurnedOver && data.has_confiscation_order && !data.has_confiscation_order_file) {
                return 'confiscation_file';
            }
            return 'next_btn';
        }

        if (step === 3) {
            for (let ai = 0; ai < data.assets.length; ai++) {
                const asset = data.assets[ai];
                for (let pi = 0; pi < asset.pieces.length; pi++) {
                    const p = asset.pieces[pi];
                    const k = (f: string) => `piece:${ai}:${pi}:${f}`;

                    if (asset.type === 'log' && !p.species) return k('species');
                    if (asset.type === 'vehicle' && !p.vehicle_type) return k('vehicle_type');
                    if (asset.type === 'equipment' && !p.equipment_type) return k('equipment_type');

                    const q = parseQuantity(p.quantity);
                    if (!q || q > MAX_PIECE_QUANTITY) return k('quantity');

                    if (!p.description.trim()) return k('description');

                    if (asset.type === 'log') {
                        for (const dim of ['length', 'width', 'height'] as const) {
                            const v = parseFloat(p[dim]);
                            if (Number.isNaN(v) || v <= 0) return k(dim);
                        }
                        if (!p.estimated_value) return k('estimated_value');
                    } else if (asset.type === 'vehicle') {
                        if (!p.plate_number) return k('plate_number');
                    }
                }
            }
            return 'next_btn';
        }

        return 'next_btn';
    }

    function handleNext() {
        if (step === 1 && canProceedStep1()) setStep(2);
        else if (step === 2 && canProceedStep2()) setStep(3);
        else if (step === 3 && canProceedStep3()) setStep(4);
        else if (step === 4) setShowConfirmModal(true);
    }

    function confirmAndSubmit() {
        transform((fd) => ({
            ...fd,
            apprehending_party: fd.apprehending_parties.filter((p) => p.trim() !== '').join('; '),
            claimants: fd.intake_mode !== 'turned_over' && fd.has_claimant
                ? fd.claimants.map(({ id_type_other, ...c }) => c)
                : [],
            has_ongoing_case: fd.has_ongoing_case === true,
            cases: fd.intake_mode !== 'turned_over' && fd.has_ongoing_case ? fd.cases : [],
        }));
        post(route('incidents.store'), {
            forceFormData: true,
            onSuccess: () => {
                setShowConfirmModal(false);
                try { localStorage.removeItem(DRAFT_KEY); } catch {}
            },
            onError: (errs) => {
                setShowConfirmModal(false);
                const keys = Object.keys(errs);
                setStep(keys.includes('intake_mode') ? 1 : keys.some((k) => !k.startsWith('assets')) ? 2 : 3);
            },
        });
    }

    // Current highlight target + helper used by every field below.
    const nextTarget = getNextTarget();
    const hl = (key: string) => (nextTarget === key ? 'nf-highlight' : '');

    // ── Piece form ────────────────────────────────────────────────────────────

    function renderPieceForm(asset: AssetRow, ai: number, pi: number) {
        const piece     = asset.pieces[pi];
        const isLog     = asset.type === 'log';
        const canGroup = quantityAllowed(asset.type, piece)
        const qty = pieceQty(piece);
        const isVehicle = asset.type === 'vehicle';
        const pk = (f: string) => `piece:${ai}:${pi}:${f}`;
        const appliedRate = isLog ? resolveRate(marketPriceMap, piece.species, apprehensionPeriod) : null;

        return (
            <div key={pi} className="rounded-lg border border-gray-200 bg-gray-50 p-4 space-y-4">
                <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-gray-700">{qty > 1 ? `Pieces ${pieceRange(asset.pieces, pi)} (×${qty})` : `Piece ${pieceRange(asset.pieces, pi)}`}</span>
                    <div className="flex items-center gap-1">
                        <Button type="button" variant="ghost" size="sm" onClick={() => duplicatePiece(ai, pi)}>
                            <Copy className="h-3.5 w-3.5 mr-1" />Duplicate
                        </Button>
                        {asset.pieces.length > 1 && (
                            <Button type="button" variant="ghost" size="sm" onClick={() => removePiece(ai, pi)}>
                                <X className="h-3.5 w-3.5 mr-1" />Remove
                            </Button>
                        )}
                    </div>
                </div>

                <div className="grid items-start gap-4 md:grid-cols-[1fr_160px]">
                    {/* Species / type */}
                    <div className="space-y-2">
                        <Label>{speciesFieldLabel(asset.type)}<span className="text-red-500">*</span></Label>
                        {isLog ? (
                            piece.speciesIsOther ? (
                                <div className="flex gap-2">
                                    <Input placeholder="Enter species" value={piece.species}
                                        className={hl(pk('species'))}
                                        onChange={(e) => updatePiece(ai, pi, { species: e.target.value })} autoFocus required />
                                    <Button type="button" variant="outline" size="sm"
                                        onClick={() => updatePiece(ai, pi, { speciesIsOther: false, species: '' })}>
                                        Choose from list
                                    </Button>
                                </div>
                            ) : (
                                <select value={piece.species} onChange={(e) => handlePieceSpeciesSelect(ai, pi, e.target.value)}
                                    className={`${selectClass} ${hl(pk('species'))}`}>
                                    <option value="" disabled>Select species…</option>
                                    {SPECIES_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                                </select>
                            )
                        ) : asset.type === 'equipment' ? (
                            piece.speciesIsOther ? (
                                <div className="flex gap-2">
                                    <Input placeholder={speciesFieldPlaceholder(asset.type)} value={piece.equipment_type}
                                        className={hl(pk('equipment_type'))}
                                        onChange={(e) => updatePiece(ai, pi, { equipment_type: e.target.value })} autoFocus required />
                                    <Button type="button" variant="outline" size="sm"
                                        onClick={() => updatePiece(ai, pi, { speciesIsOther: false, equipment_type: '' })}>
                                        Choose from list
                                    </Button>
                                </div>
                            ) : (
                                <select value={piece.equipment_type} onChange={(e) => handlePieceEquipmentSelect(ai, pi, e.target.value)}
                                    className={`${selectClass} ${hl(pk('equipment_type'))}`}>
                                    <option value="" disabled>Select equipment type…</option>
                                    {EQUIPMENT_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                                </select>
                            )
                        ) : (
                            <Input placeholder={speciesFieldPlaceholder(asset.type)} value={piece.vehicle_type}
                                className={hl(pk('vehicle_type'))}
                                onChange={(e) => updatePiece(ai, pi, { vehicle_type: e.target.value })} required />
                        )}
                        <InputError message={pieceError(ai, pi, 'species')} />
                    </div>

                    {/* Quantity */}
                    <div className="space-y-2">
                        <Label>Quantity<span className="text-red-500">*</span></Label>
                        <Input type="number" min={1} max={MAX_PIECE_QUANTITY} step={1}
                            value={piece.quantity} disabled={!canGroup}
                            className={hl(pk('quantity'))}
                            onChange={(e) => updatePiece(ai, pi, { quantity: e.target.value })}
                            onBlur={() => { if (!parseQuantity(piece.quantity)) updatePiece(ai, pi, { quantity: '1' }); }}
                            required />
                        <InputError message={pieceError(ai, pi, 'quantity')} />
                    </div>
                </div>

                {/* Hint under the row */}
                <p className="-mt-2 text-xs text-gray-500">
                    {canGroup
                        ? (isLog
                            ? 'Use only if every piece has the same species, dimensions and description. Otherwise add a separate entry.'
                            : 'Use only if every item has the same type and description. Otherwise add a separate entry.')
                        : (isVehicle
                            ? 'Each vehicle is entered separately (unique plate number).'
                            : 'Equipment with a serial number is entered one at a time.')}
                </p>

                {/* Description */}
                <div className="space-y-2">
                    <Label>Description<span className="text-red-500">*</span></Label>
                    <Input value={piece.description}
                        className={hl(pk('description'))}
                        onChange={(e) => updatePiece(ai, pi, { description: e.target.value })}
                        placeholder={descriptionPlaceholder(asset.type)}
                        required />
                    <InputError message={pieceError(ai, pi, 'description')} />
                    {pi > 0 && asset.pieces[pi - 1]?.description && (
                        <button type="button" className="text-xs text-emerald-700 hover:underline"
                            onClick={() => updatePiece(ai, pi, { description: asset.pieces[pi - 1].description })}>
                            Same as previous entry description
                        </button>
                    )}
                </div>

                {/* Log: dimensions */}
                {isLog && (
                    <div className="grid gap-4 md:grid-cols-3">
                        <div className="space-y-2">
                            <Label>Dimensions (L × W × H)<span className="text-red-500">*</span></Label>
                            <div className="grid grid-cols-3 gap-2">
                                {(['length','width','height'] as const).map((dim) => (
                                    <Input key={dim} type="number" min="0" step="0.01"
                                        placeholder={dim.charAt(0).toUpperCase() + dim.slice(1)}
                                        value={piece[dim]}
                                        className={hl(pk(dim))}
                                        onChange={(e) => handlePieceDimensionChange(ai, pi, dim, e.target.value)} required />
                                ))}
                            </div>
                            <InputError message={pieceError(ai, pi, 'length')} />
                        </div>
                        <div className="space-y-2">
                            <Label>Volume (bd.ft)<span className="text-red-500">*</span></Label>
                            <Input type="number" step="0.01" min="0" value={piece.volume_bd_ft}
                                onChange={(e) => handlePieceVolumeBdFtChange(ai, pi, e.target.value)}
                                disabled className="bg-gray-100" />
                            <p className="text-xs text-gray-500">Auto-converted from dimensions</p>
                            <InputError message={pieceError(ai, pi, 'volume_bd_ft')} />
                        </div>
                        <div className="space-y-2">
                            <Label>Volume (cu.m)</Label>
                            <Input type="number" step="0.0001" min="0" value={piece.volume_cu_m}
                                readOnly disabled className="bg-gray-100" />
                            <p className="text-xs text-gray-500">Auto-converted from bd.ft</p>
                        </div>
                        <div className="space-y-2">
                            <Label>Estimated Value (₱)<span className="text-red-500">*</span></Label>
                            <Input type="text" inputMode="decimal"
                                value={formatWithCommas(piece.estimated_value)}
                                onChange={(e) => {
                                    const v = sanitizeMoney(e.target.value);
                                    updatePiece(ai, pi, { estimated_value: v, estimated_value_auto: false, estimated_value_manual: v !== '' });
                                }}
                                readOnly={piece.estimated_value_auto}
                                placeholder="0.00"
                                className={`${piece.estimated_value_auto ? 'bg-gray-100' : ''} ${hl(pk('estimated_value'))}`} required />
                            {piece.estimated_value_auto && appliedRate && apprehensionPeriod ? (
                                <p className="text-xs text-emerald-700">
                                    Auto-computed: {piece.volume_bd_ft} bd.ft × ₱{formatWithCommas(appliedRate.price.toFixed(2))}{' '}
                                    ({appliedRate.scope === 'month'
                                        ? `${MONTH_NAMES[apprehensionPeriod.month]} ${apprehensionPeriod.year} monthly rate`
                                        : `${apprehensionPeriod.year} whole-year rate`})
                                    {' · '}
                                    <button type="button" className="underline"
                                        onClick={() => updatePiece(ai, pi, { estimated_value_auto: false, estimated_value_manual: true })}>
                                        Enter manually
                                    </button>
                                </p>
                            ) : piece.estimated_value_manual && appliedRate ? (
                                <p className="text-xs text-gray-500">
                                    Manually entered. Market rate available: ₱{formatWithCommas(appliedRate.price.toFixed(2))}{' · '}
                                    <button type="button" className="text-emerald-700 underline"
                                        onClick={() => updatePiece(ai, pi, { estimated_value_manual: false }, true)}>
                                        Use market rate
                                    </button>
                                </p>
                            ) : piece.species && !piece.speciesIsOther && apprehensionPeriod && !appliedRate ? (
                                <p className="text-xs text-amber-700">
                                    No market price set for {piece.species} ({MONTH_NAMES[apprehensionPeriod.month]} {apprehensionPeriod.year} or whole year {apprehensionPeriod.year}) — enter manually.
                                </p>
                            ) : null}
                            <InputError message={pieceError(ai, pi, 'estimated_value')} />
                        </div>
                    </div>
                )}

                {isVehicle && (
                    <div className="max-w-xs space-y-2">
                        <Label>Conveyance / Plate No.<span className="text-red-500">*</span></Label>
                        <Input value={piece.plate_number}
                            className={hl(pk('plate_number'))}
                            onChange={(e) => updatePiece(ai, pi, { plate_number: e.target.value })} required />
                        <InputError message={pieceError(ai, pi, 'plate_number')} />
                    </div>
                )}

                {asset.type === 'equipment' && (
                    <div className="max-w-xs space-y-2">
                        <Label>Serial Number</Label>
                        <Input placeholder="e.g. SN-123456" value={piece.serial_number}
                            onChange={(e) => updatePiece(ai, pi, { serial_number: e.target.value, ...(e.target.value.trim() ? { quantity: '1' } : {}) })} />
                        <InputError message={pieceError(ai, pi, 'serial_number')} />
                    </div>
                )}  
            </div>
        );
    }

    // ── Step 1: Intake Mode ──────────────────────────────────────────────────

    function renderStep1() {
        return (
            <Card className="border-0 shadow-sm">
                <CardHeader className="border-b border-gray-100">
                    <CardTitle className="text-xl">How did this asset reach MES?</CardTitle>
                    <p className="text-sm text-gray-600">
                        This determines which documents are required and applies to every item in this incident.
                    </p>
                </CardHeader>
                <CardContent className="pt-6">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <button type="button" onClick={() => handleIntakeModeChange('apprehended')}
                            className={`flex items-start gap-3 rounded-lg border-2 p-5 text-left transition ${
                                data.intake_mode === 'apprehended'
                                    ? 'border-emerald-600 bg-emerald-50'
                                    : 'border-gray-200 bg-white hover:bg-gray-50'} ${hl('intake_mode')}`}>
                            <Shield className={`mt-0.5 h-5 w-5 shrink-0 ${data.intake_mode === 'apprehended' ? 'text-emerald-700' : 'text-gray-400'}`} />
                            <span>
                                <span className="block text-sm font-semibold text-gray-900">Apprehended</span>
                                <span className="mt-1 block text-xs text-gray-500">
                                    Requires DAO Forms, Tally Sheets, and a scanned AAP document.
                                </span>
                            </span>
                        </button>
                        <button type="button" onClick={() => handleIntakeModeChange('turned_over')}
                            className={`flex items-start gap-3 rounded-lg border-2 p-5 text-left transition ${
                                data.intake_mode === 'turned_over'
                                    ? 'border-emerald-600 bg-emerald-50'
                                    : 'border-gray-200 bg-white hover:bg-gray-50'} ${hl('intake_mode')}`}>
                            <Truck className={`mt-0.5 h-5 w-5 shrink-0 ${data.intake_mode === 'turned_over' ? 'text-emerald-700' : 'text-gray-400'}`} />
                            <span>
                                <span className="block text-sm font-semibold text-gray-900">Turned Over</span>
                                <span className="mt-1 block text-xs text-gray-500">
                                    Requires an STCP document upload.
                                </span>
                            </span>
                        </button>
                    </div>
                    {!data.intake_mode && (
                        <p className="mt-4 text-xs text-gray-400">Select one above to continue.</p>
                    )}
                </CardContent>
            </Card>
        );
    }

    // ── Step 2: Incident Details ─────────────────────────────────────────────

    function renderStep2() {
        const isTurnedOver = data.intake_mode === 'turned_over';

        function renderClaimantForm(c: ClaimantRow, i: number) {
            const config = VALID_IDS.find((id) => id.label === c.id_type);
            const idDisabled = !c.id_type && !c.id_type_other;
            const isPhilSys = c.id_type === 'PhilSys (National ID)';

            function handleIdNumberChange(raw: string) {
                if (isPhilSys) {
                    const digits = raw.replace(/\D/g, '').slice(0, 16);
                    updateClaimant(i, { id_number: digits.replace(/(\d{4})(?=\d)/g, '$1-') });
                } else {
                    updateClaimant(i, { id_number: raw });
                }
            }

            return (
                <div key={i} className="space-y-4 rounded-lg border border-gray-200 bg-gray-50 p-4">
                    <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold text-gray-700">Claimant {i + 1}</span>
                        {data.claimants.length > 1 && (
                            <Button type="button" variant="ghost" size="sm" onClick={() => removeClaimant(i)}>
                                <X className="mr-1 h-3.5 w-3.5" />Remove
                            </Button>
                        )}
                    </div>

                    <div className="grid gap-4 md:grid-cols-2">
                        <div className="space-y-2">
                            <Label>Claimant / Offender Name<span className="text-red-500">*</span></Label>
                            <Input value={c.name} className={hl(`claimant:${i}:name`)}
                                onChange={(e) => updateClaimant(i, { name: e.target.value })} required />
                            <InputError message={claimantError(i, 'name')} />
                        </div>

                        <div className="space-y-2">
                            <Label>Claimant Address<span className="text-red-500">*</span></Label>
                            <div className="flex gap-2">
                                <Input value={c.address} placeholder="Municipality, Barangay"
                                    readOnly className="cursor-default bg-white" required />
                                <Button type="button" variant="outline" className={hl(`claimant:${i}:address`)}
                                    onClick={() => {
                                        const parts = c.address.split(', ');
                                        setAddressMunicipality(parts[0] ?? '');
                                        setAddressBarangay(parts[1] ?? '');
                                        setAddressPickerIndex(i);
                                    }}>
                                    Pick Address
                                </Button>
                            </div>
                            <InputError message={claimantError(i, 'address')} />
                        </div>

                        <div className="space-y-2">
                            <Label>Date of Birth<span className="text-red-500">*</span></Label>
                            <Input type="date" value={c.date_of_birth} max={todayLocal()}
                                className={hl(`claimant:${i}:dob`)}
                                onChange={(e) => updateClaimant(i, { date_of_birth: e.target.value })} required />
                            <InputError message={claimantError(i, 'date_of_birth')} />
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-2">
                                <Label>Valid ID Type</Label>
                                {c.id_type_other ? (
                                    <div className="flex gap-2">
                                        <Input placeholder="Specify ID type" value={c.id_type} autoFocus
                                            onChange={(e) => updateClaimant(i, { id_type: e.target.value })} />
                                        <Button type="button" variant="outline" size="sm"
                                            onClick={() => updateClaimant(i, { id_type_other: false, id_type: '', id_number: '' })}>
                                            Back
                                        </Button>
                                    </div>
                                ) : (
                                    <select value={c.id_type} className={selectClass}
                                        onChange={(e) => {
                                            const selected = e.target.value;
                                            if (selected === 'Others') {
                                                updateClaimant(i, { id_type_other: true, id_type: '', id_number: '' });
                                            } else {
                                                updateClaimant(i, { id_type: selected, id_number: '' });
                                            }
                                        }}>
                                        <option value="" disabled>Select ID type…</option>
                                        {VALID_IDS.map((id) => (
                                            <option key={id.label} value={id.label}>{id.label}</option>
                                        ))}
                                    </select>
                                )}
                                <InputError message={claimantError(i, 'id_type')} />
                            </div>

                            <div className="space-y-2">
                                <Label>ID Number</Label>
                                <Input
                                    value={c.id_number}
                                    onChange={(e) => handleIdNumberChange(e.target.value)}
                                    placeholder={idDisabled ? 'Select an ID type first'
                                        : c.id_type_other ? 'Enter ID number'
                                        : (config?.placeholder ?? 'Enter ID number')}
                                    disabled={idDisabled}
                                    inputMode={isPhilSys ? 'numeric' : undefined}
                                    maxLength={isPhilSys ? 19 : undefined}
                                    className={idDisabled ? 'bg-gray-50 text-gray-400' : undefined}
                                />
                                <InputError message={claimantError(i, 'id_number')} />
                            </div>
                        </div>
                    </div>
                </div>
            );
        }

        return (
            <div className="space-y-6">
                <Card className="border-0 shadow-sm">
                    <CardHeader className="border-b border-gray-100">
                        <CardTitle className="text-xl">
                            {isTurnedOver ? 'Turn-Over Details' : 'Apprehension Details'}
                        </CardTitle>
                        <p className="text-sm text-gray-600">
                            {isTurnedOver
                                ? 'Details shared across every item turned over in this incident.'
                                : 'Details shared across every item apprehended in this incident.'}
                        </p>
                        {previewCode && (
                            <span className="mt-2 inline-flex w-fit items-center rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-mono font-semibold text-emerald-800">
                                Asset ID: {previewCode}
                            </span>
                        )}
                    </CardHeader>
                    <CardContent className="space-y-6 pt-6">
                        {/* Dates */}
                        <div className="grid gap-4 md:grid-cols-3">
                            <div className="space-y-2">
                                <Label>{isTurnedOver ? 'Date of Turn-Over' : 'Date of Apprehension'}<span className="text-red-500">*</span></Label>
                                <Input type="date" value={data.date_of_apprehension}
                                    className={hl('date_of_apprehension')}
                                    onChange={(e) => handleDateOfApprehensionChange(e.target.value)} required />
                                <InputError message={errors.date_of_apprehension} />
                            </div>
                            <div className="space-y-2">
                                <Label>{isTurnedOver ? 'Time of Turn-Over' : 'Time of Apprehension'}<span className="text-red-500">*</span></Label>
                                <Input type="time" value={data.time_of_apprehension}
                                    className={hl('time_of_apprehension')}
                                    onChange={(e) => setData('time_of_apprehension', e.target.value)} required />
                                <InputError message={errors.time_of_apprehension} />
                            </div>
                            <div className="space-y-2">
                                <Label>{isTurnedOver ? 'Date Submitted (Turn-Over Report)' : 'Date Submitted (Apprehension Report)'}<span className="text-red-500">*</span></Label>
                                <Input type="date" value={data.date_report_submitted}
                                    className={hl('date_report_submitted')}
                                    onChange={(e) => setData('date_report_submitted', e.target.value)} required />
                                <InputError message={errors.date_report_submitted} />
                            </div>
                        </div>

                        {/* Location */}
                        <div className="grid gap-4 md:grid-cols-3">
                            <div className="space-y-2">
                                <Label>Province</Label>
                                <select className={selectClass} value="Catanduanes" disabled>
                                    <option value="Catanduanes">Catanduanes</option>
                                </select>
                            </div>
                            <div className="space-y-2">
                                <Label>{isTurnedOver ? 'Municipality (Place of Turn-Over)' : 'Municipality (Place of Apprehension)'}<span className="text-red-500">*</span></Label>
                                <select value={data.place_of_apprehension} onChange={(e) => handleMunicipalityChange(e.target.value)}
                                    className={`${selectClass} ${hl('place_of_apprehension')}`} required>
                                    <option value="" disabled>-- Select Municipality --</option>
                                    {municipalities.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                                </select>
                                <InputError message={errors.place_of_apprehension} />
                            </div>
                            <div className="space-y-2">
                                <Label>Land Class<span className="text-red-500">*</span></Label>
                                <select value={data.area} onChange={(e) => setData('area', e.target.value)}
                                    className={`${selectClass} ${hl('area')}`} required>
                                    <option value="" disabled>Select land class…</option>
                                    <option value="Timberland">Timberland</option>
                                    <option value="Protected Area">Protected Area</option>
                                    <option value="Alienable & Disposable">Alienable &amp; Disposable</option>
                                </select>
                                <InputError message={errors.area} />
                            </div>
                        </div>

                        <div className="grid gap-4 md:grid-cols-3">
                            <div className="space-y-2">
                                <Label>Barangay<span className="text-red-500">*</span></Label>
                                <select value={data.barangay} onChange={(e) => setData('barangay', e.target.value)}
                                    disabled={!data.place_of_apprehension}
                                    className={`${selectClass} ${hl('barangay')} ${!data.place_of_apprehension ? 'opacity-50 cursor-not-allowed' : ''}`} required>
                                    <option value="" disabled>
                                        {data.place_of_apprehension ? 'Select barangay…' : 'Select a municipality first'}
                                    </option>
                                    {(barangaysByMunicipality[data.place_of_apprehension] ?? []).map((b) => (
                                        <option key={b} value={b}>{b}</option>
                                    ))}
                                </select>
                                <InputError message={errors.barangay} />
                            </div>
                            <div className="space-y-2">
                                <Label>Sitio</Label>
                                <Input value={data.sitio} placeholder="Optional" onChange={(e) => setData('sitio', e.target.value)} />
                                <InputError message={errors.sitio} />
                            </div>
                        </div>

                        {/* Coordinates + Parties */}
                        <div className="grid gap-4 md:grid-cols-2">
                            <div className="space-y-2">
                                <div className="flex items-center justify-between">
                                    <Label>{isTurnedOver ? 'Turn-Over Site Coordinates' : 'Apprehension Site Coordinates'}<span className="text-red-500">*</span></Label>
                                    <button
                                        type="button"
                                        onClick={() => setCoordsMode((m) => m === 'map' ? 'manual' : 'map')}
                                        className="text-xs font-medium text-emerald-700 hover:underline"
                                    >
                                        {coordsMode === 'map' ? 'Type manually instead' : 'Pick on map instead'}
                                    </button>
                                </div>
                                {coordsMode === 'map' ? (
                                    <div className="flex gap-2">
                                        <Input
                                            placeholder="e.g. 13.5833, 124.2333"
                                            value={data.coordinates}
                                            readOnly
                                            className="bg-gray-50"
                                            required
                                        />
                                        <Button type="button" variant="outline" className={hl('coordinates')} onClick={() => setShowCoordinatesPicker(true)}>
                                            Pick on Map
                                        </Button>
                                    </div>
                                ) : (
                                    <div className="space-y-1">
                                        <Input
                                            placeholder="e.g. 13.5833, 124.2333"
                                            value={data.coordinates}
                                            onChange={(e) => setData('coordinates', e.target.value)}
                                            className={hl('coordinates')}
                                            required
                                            autoFocus
                                        />
                                        <p className="text-xs text-gray-500">Format: latitude, longitude (e.g. 13.7481, 124.2439)</p>
                                    </div>
                                )}
                                {data.coordinates && (
                                    <p className="text-xs text-emerald-700">
                                        Coordinates set: <span className="font-mono">{data.coordinates}</span>
                                    </p>
                                )}
                                <InputError message={errors.coordinates} />
                            </div>
                            <div className="space-y-2">
                                <Label>{isTurnedOver ? 'Turning-Over Party' : 'Apprehending Party'}<span className="text-red-500">*</span></Label>
                                <div className="space-y-2">
                                    {data.apprehending_parties.map((party, i) => (
                                        <div key={i} className="flex gap-2">
                                            <Input value={party}
                                                className={i === 0 ? hl('apprehending_party') : undefined}
                                                onChange={(e) => updateApprehendingParty(i, e.target.value)}
                                                placeholder="e.g. PENRO Catanduanes MES" required />
                                            {data.apprehending_parties.length > 1 && (
                                                <Button type="button" variant="ghost" size="sm" onClick={() => removeApprehendingParty(i)}>
                                                    <X className="h-4 w-4" />
                                                </Button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                                <Button type="button" variant="outline" size="sm" onClick={addApprehendingParty}>
                                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                                    {isTurnedOver ? 'Add Another Turning-Over Party' : 'Add Another Apprehending Party'}
                                </Button>
                                <InputError message={(errors as Record<string,string>).apprehending_party} />
                            </div>
                        </div>

                        {!isTurnedOver && (
                            <div className="space-y-2">
                                <Label>Initial Custodian (before PENRO)</Label>
                                <Input placeholder="e.g. Police / ENRO field officer who first held the item"
                                    value={data.initial_custodian_name}
                                    onChange={(e) => setData('initial_custodian_name', e.target.value)} />
                                <p className="text-xs text-gray-500">Leave blank if PENRO received it directly.</p>
                            </div>
                        )}
                    </CardContent>
                </Card>

                {/* Claimant */}
                {!isTurnedOver && (
                    <Card className="border-0 shadow-sm">
                        <CardHeader className="border-b border-gray-100">
                            <CardTitle className="text-base">Claimant</CardTitle>
                            <p className="text-sm text-gray-600">Did a claimant or offender come forward?</p>
                        </CardHeader>
                        <CardContent className="pt-4 space-y-4">
                            <div className="flex gap-2">
                                {[true, false].map((val) => (
                                    <button key={String(val)} type="button" onClick={() => handleClaimantToggle(val)}
                                        className={`flex-1 rounded-md border px-4 py-2 text-sm font-medium transition ${
                                            data.has_claimant === val
                                                ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                                                : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'} ${hl('claimant_choice')}`}>
                                        {val ? 'Yes' : 'No'}
                                    </button>
                                ))}
                            </div>
                            <p className="text-xs text-gray-500">
                                {data.has_claimant === null
                                    ? 'Select one above to continue.'
                                    : data.has_claimant
                                        ? 'A claimant/offender has come forward regarding this apprehension.'
                                        : 'Abandoned — no claimant came forward. This proceeds toward automatic confiscation per DAO 97-32.'}
                            </p>
                            {data.has_claimant && (
                                <div className="space-y-4">
                                    {data.claimants.map((c, i) => renderClaimantForm(c, i))}
                                    <Button type="button" variant="outline" size="sm" onClick={addClaimant}
                                        disabled={data.claimants.length >= MAX_CLAIMANTS}>
                                        <Plus className="mr-1.5 h-3.5 w-3.5" />Add claimant
                                    </Button>
                                    <InputError message={(errors as Record<string, string>).claimants} />
                                </div>
                            )}
                        </CardContent>
                    </Card>
                )}

                {/* Legal */}
                {!isTurnedOver && (
                    <Card className="border-0 shadow-sm border-amber-100">
                        <CardHeader className="border-b border-amber-100 bg-amber-50 rounded-t-lg">
                            <div className="flex items-center gap-1.5">
                                <CardTitle className="text-base">Legal Case</CardTitle>
                                <TooltipProvider delayDuration={100}>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <button
                                                type="button"
                                                aria-label="What does the confiscation order option mean?"
                                                className="rounded-full text-gray-400 hover:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                                            >
                                                <Info className="h-4 w-4" aria-hidden="true" />
                                            </button>
                                        </TooltipTrigger>
                                        <TooltipContent side="right" className="max-w-[300px] space-y-2 text-xs">
                                            <p className="font-semibold">Legal Case options</p>
                                            <div>
                                                <p className="font-medium">Confiscation / Forfeiture Order</p>
                                                <p className="text-gray-600">
                                                    Choose this if an official order to confiscate or forfeit these items has already
                                                    been issued. You will need to upload a scanned copy (PDF). Leave it as "No
                                                    confiscation order" if none has been issued yet.
                                                </p>
                                            </div>
                                            <p className="text-gray-500">
                                                The case question and the order are independent. Check with your supervisor if unsure.
                                            </p>
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </div>
                            <p className="text-sm text-gray-600">Applies to all items in this incident.</p>
                        </CardHeader>
                        <CardContent className="pt-4 space-y-4">
                            <div className="space-y-2">
                                <Label className="block">Has a court or prosecutor case been filed?<span className="text-red-500">*</span></Label>
                                <div className="flex gap-2">
                                    {[true, false].map((val) => (
                                        <button key={String(val)} type="button" aria-pressed={data.has_ongoing_case === val}
                                            onClick={() => setData('has_ongoing_case', val)}
                                            className={`flex-1 rounded-md border px-4 py-2 text-sm font-medium transition ${
                                                data.has_ongoing_case === val
                                                    ? 'border-amber-600 bg-amber-100 text-amber-900'
                                                    : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'} ${hl('case_choice')}`}>
                                            {val ? 'Yes' : 'No'}
                                        </button>
                                    ))}
                                </div>
                                {data.has_ongoing_case && (
                                    <>
                                        <p className="text-xs text-gray-500">
                                            Fill in what you know. Anything not yet available can be left blank and added later.
                                        </p>
                                        <CaseListFields
                                            cases={data.cases}
                                            onChange={(cases) => setData('cases', cases)}
                                            errors={errors as Record<string, string>}
                                        />
                                    </>
                                )}
                            </div>

                            <div className="space-y-2">
                                <Label className="block">Confiscation / forfeiture order</Label>
                                <button type="button" onClick={() => setData('has_confiscation_order', !data.has_confiscation_order)}
                                    className={`w-full rounded-md border px-4 py-2 text-sm font-medium transition ${
                                        data.has_confiscation_order
                                            ? 'border-red-600 bg-red-100 text-red-900'
                                            : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'}`}>
                                    {data.has_confiscation_order ? 'Confiscation / Forfeiture Order' : 'No confiscation order'}
                                </button>
                            </div>

                            {data.has_confiscation_order && (
                                <div className="space-y-2">
                                    <Label htmlFor="confiscation-order-file">
                                        Confiscation / Forfeiture Order Document
                                        <span className="text-red-500">*</span>
                                    </Label>
                                    {data.has_confiscation_order_file ? (
                                        <div className="flex items-center justify-between rounded-md border border-red-200 bg-red-50 px-3 py-2.5">
                                            <div className="flex items-center gap-2 min-w-0">
                                                {/* simple PDF icon */}
                                                <svg className="h-4 w-4 shrink-0 text-red-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                                                    <polyline points="14 2 14 8 20 8"/>
                                                </svg>
                                                <span className="text-sm font-medium text-red-900 truncate">
                                                    {data.has_confiscation_order_file.name}
                                                </span>
                                                <span className="text-xs text-red-600 shrink-0">
                                                    ({(data.has_confiscation_order_file.size / 1024).toFixed(0)} KB)
                                                </span>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => setData('has_confiscation_order_file', null)}
                                                className="ml-3 shrink-0 text-red-400 hover:text-red-600 transition"
                                            >
                                                <X className="h-4 w-4" />
                                            </button>
                                        </div>
                                    ) : (
                                        <label
                                            htmlFor="confiscation-order-file"
                                            className={`flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-md border-2 border-dashed border-red-200 bg-red-50 px-4 py-6 text-center hover:border-red-400 hover:bg-red-50 transition ${hl('confiscation_file')}`}
                                        >
                                            <svg className="h-6 w-6 text-red-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                                                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                                                <polyline points="14 2 14 8 20 8"/>
                                                <line x1="12" y1="18" x2="12" y2="12"/>
                                                <line x1="9" y1="15" x2="15" y2="15"/>
                                            </svg>
                                            <span className="text-sm font-medium text-red-700">Click to upload PDF</span>
                                            <span className="text-xs text-red-500">PDF only · max 10 MB</span>
                                            <input
                                                id="confiscation-order-file"
                                                type="file"
                                                accept="application/pdf"
                                                className="sr-only"
                                                onChange={(e) => {
                                                    const file = e.target.files?.[0] ?? null;
                                                    setData('has_confiscation_order_file', file);
                                                    // reset input so the same file can be re-selected after removal
                                                    e.target.value = '';
                                                }}
                                            />
                                        </label>
                                    )}
                                    <p className="text-xs text-gray-500">
                                        Upload a scanned copy of the confiscation or forfeiture order.
                                    </p>
                                    <InputError message={(errors as Record<string, string>).has_confiscation_order_file} />
                                </div>
                            )}
                        </CardContent>
                    </Card>
                )}
            </div>
        );
    }

    // ── Step 3: Assets & Pieces ──────────────────────────────────────────────
    function assetTotals(asset: AssetRow) {
        let totalBdFt = 0, totalCuM = 0, totalVal = 0, totalPieces = 0;
        asset.pieces.forEach((p) => {
            const q = pieceQty(p);
            totalPieces += q;
            totalBdFt += (parseFloat(p.volume_bd_ft) || 0) * q;
            totalCuM  += (parseFloat(p.volume_cu_m)  || 0) * q;
            totalVal  += (parseFloat(p.estimated_value) || 0) * q;
        });
        return { totalBdFt, totalCuM, totalVal, totalPieces };
    }

    function renderStep3() {
        return (
            <div className="space-y-4">
                {data.assets.map((asset, ai) => (
                    <Card key={ai} className="border-0 shadow-sm">
                        <CardHeader className="flex flex-row items-center justify-between border-b border-gray-100">
                            <CardTitle className="text-base">
                                Item {ai + 1}
                                <span className="ml-2 text-xs font-normal text-gray-500">
                                    ({assetTotals(asset).totalPieces} {assetTotals(asset).totalPieces === 1 ? 'piece' : 'pieces'})
                                </span>
                            </CardTitle>
                            {data.assets.length > 1 && (
                                <Button type="button" variant="ghost" size="sm" onClick={() => removeAssetRow(ai)}>
                                    <Trash2 className="mr-1.5 h-4 w-4" />Remove Item
                                </Button>
                            )}
                        </CardHeader>
                        <CardContent className="space-y-6 pt-6">
                            <div className={`grid gap-4 ${data.intake_mode !== 'turned_over' ? 'md:grid-cols-2' : 'md:grid-cols-1'}`}>
                                <div className="space-y-2">
                                    <Label>Asset Type<span className="text-red-500">*</span></Label>
                                    <select value={asset.type} onChange={(e) => updateAsset(ai, 'type', e.target.value)} className={selectClass} required>
                                        {availableTypes(ai).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                                    </select>
                                    <InputError message={assetError(ai, 'type')} />
                                </div>
                                {data.intake_mode !== 'turned_over' && (
                                    <div className="space-y-2">
                                        <Label>Apprehending Agency<span className="text-red-500">*</span></Label>
                                        <Input value={asset.apprehending_agency}
                                            onChange={(e) => updateAsset(ai, 'apprehending_agency', e.target.value)} required />
                                        <InputError message={assetError(ai, 'apprehending_agency')} />
                                    </div>
                                )}
                            </div>

                            <div className="space-y-3">
                                <div className="flex items-center justify-between">
                                    <h4 className="text-sm font-semibold text-gray-700">Pieces — group identical pieces with Quantity</h4>
                                    <span className="text-xs text-gray-500">
                                        {asset.pieces.length} {asset.pieces.length === 1 ? 'entry' : 'entries'} · {assetTotals(asset).totalPieces} pieces
                                    </span>
                                </div>
                                {asset.pieces.map((_, pi) => renderPieceForm(asset, ai, pi))}

                                {asset.type === 'log' && assetTotals(asset).totalPieces > 1 && (() => {
                                    const { totalBdFt, totalCuM, totalVal } = assetTotals(asset);
                                    return (
                                        <div className="flex flex-wrap gap-4 rounded-lg border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm">
                                            <div className="flex items-center gap-1.5 text-emerald-800">
                                                <Calculator className="h-3.5 w-3.5 shrink-0" />
                                                <span className="font-semibold">Running totals:</span>
                                            </div>
                                            <span className="text-emerald-700">
                                                <span className="font-medium">{totalBdFt.toFixed(2)}</span> bd.ft
                                            </span>
                                            <span className="text-emerald-700">
                                                <span className="font-medium">{totalCuM.toFixed(4)}</span> cu.m
                                            </span>
                                            {totalVal > 0 && (
                                                <span className="text-emerald-700">
                                                    ₱<span className="font-medium">{totalVal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</span>
                                                </span>
                                            )}
                                            <span className="ml-auto text-emerald-600 text-xs">
                                                {assetTotals(asset).totalPieces} pieces
                                            </span>
                                        </div>
                                    );
                                })()}

                                <Button type="button" variant="outline" size="sm" onClick={() => addPiece(ai)}>
                                    <Plus className="mr-1.5 h-3.5 w-3.5" />Add Piece
                                </Button>
                            </div>
                        </CardContent>
                    </Card>
                ))}

                {data.assets.length < types.length && (
                    <Button type="button" variant="outline" onClick={addAssetRow}>
                        <Plus className="mr-1.5 h-4 w-4" />Add Another Item
                    </Button>
                )}

                {totalPiecesOf(data.assets) > MAX_PIECES_PER_INCIDENT && (
                    <p className="text-sm text-red-600">
                        An incident can hold at most {MAX_PIECES_PER_INCIDENT} pieces in total.
                    </p>
                )}
                <InputError message={(errors as Record<string, string>).assets} />
            </div>
        );
    }


    // ── Step 4: Review ───────────────────────────────────────────────────────

    function renderStep4() {
        const isTurnedOver = data.intake_mode === 'turned_over';
        const money = (v: string | number) =>
            `₱${Number(v).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const num = (v: string | number, d = 2) =>
            Number(v).toLocaleString('en-PH', { minimumFractionDigits: d, maximumFractionDigits: d });

        const EditButton = ({ to }: { to: number }) => (
            <Button type="button" variant="outline" size="sm" onClick={() => setStep(to)}>
                Edit
            </Button>
        );

        type ReviewCol = { header: string; right?: boolean; cell: (p: PieceRow, q: number) => React.ReactNode };

        function columnsFor(type: string): ReviewCol[] {
            if (type === 'log') {
                return [
                    {
                        header: 'Species',
                        cell: (p) => (
                            <>
                                <span className="font-medium text-gray-900">{p.species || '—'}</span>
                                {p.description && <p className="text-xs text-gray-500">{p.description}</p>}
                            </>
                        ),
                    },
                    { header: 'Dimensions (L × W × H)', cell: (p) => `${p.length || '—'} × ${p.width || '—'} × ${p.height || '—'}` },
                    { header: 'Qty', right: true, cell: (_, q) => `×${q}` },
                    {
                        header: 'Volume (bd.ft)',
                        right: true,
                        cell: (p, q) =>
                            p.volume_bd_ft ? (
                                <>
                                    {num(parseFloat(p.volume_bd_ft) * q)}
                                    {q > 1 && <p className="text-xs text-gray-500">{num(p.volume_bd_ft)} each</p>}
                                </>
                            ) : '—',
                    },
                    {
                        header: 'Est. Value',
                        right: true,
                        cell: (p, q) =>
                            p.estimated_value ? (
                                <>
                                    {money(parseFloat(p.estimated_value) * q)}
                                    {q > 1 && <p className="text-xs text-gray-500">{money(p.estimated_value)} each</p>}
                                </>
                            ) : '—',
                    },
                ];
            }
            if (type === 'vehicle') {
                return [
                    { header: 'Vehicle Type', cell: (p) => <span className="font-medium text-gray-900">{p.vehicle_type || '—'}</span> },
                    { header: 'Plate No.', cell: (p) => <span className="font-mono">{p.plate_number || '—'}</span> },
                    { header: 'Qty', right: true, cell: (_, q) => `×${q}` },
                    { header: 'Description', cell: (p) => p.description || '—' },
                ];
            }
            return [
                { header: 'Equipment Type', cell: (p) => <span className="font-medium text-gray-900">{p.equipment_type || '—'}</span> },
                { header: 'Serial No.', cell: (p) => <span className="font-mono">{p.serial_number || '—'}</span> },
                { header: 'Qty', right: true, cell: (_, q) => `×${q}` },
                { header: 'Description', cell: (p) => p.description || '—' },
            ];
        }

        const totalPieces = totalPiecesOf(data.assets);

        return (
            <div className="space-y-6">
                <p className="text-sm text-gray-600">
                    Review everything below. Use Edit to go back to a step before recording.
                </p>

                {/* Incident details */}
                <Card className="border-0 shadow-sm">
                    <CardHeader className="flex flex-row items-start justify-between gap-3 border-b border-gray-100">
                        <div>
                            <CardTitle className="text-xl">
                                {isTurnedOver ? 'Turn-Over Details' : 'Apprehension Details'}
                            </CardTitle>
                            <p className="text-sm text-gray-600">Shared across every item in this incident.</p>
                            {previewCode && (
                                <span className="mt-2 inline-flex w-fit items-center rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-mono font-semibold text-emerald-800">
                                    Asset ID: {previewCode}
                                </span>
                            )}
                        </div>
                        <EditButton to={2} />
                    </CardHeader>
                    <CardContent className="pt-6">
                        <dl className="grid gap-4 sm:grid-cols-2">
                            <ReviewField label="Intake Mode" value={labelFor(modes, data.intake_mode)} />
                            <ReviewField label="Province" value="Catanduanes" />
                            <ReviewField
                                label={isTurnedOver ? 'Date of Turn-Over' : 'Date of Apprehension'}
                                value={data.date_of_apprehension}
                            />
                            <ReviewField
                                label={isTurnedOver ? 'Date Submitted (Turn-Over Report)' : 'Date Submitted (Apprehension Report)'}
                                value={data.date_report_submitted}
                            />
                            <ReviewField
                                label={isTurnedOver ? 'Municipality (Place of Turn-Over)' : 'Municipality (Place of Apprehension)'}
                                value={labelFor(municipalities, data.place_of_apprehension)}
                            />
                            <ReviewField
                                label={isTurnedOver ? 'Time of Turn-Over' : 'Time of Apprehension'}
                                value={formatTime(data.time_of_apprehension) === '—' ? '' : formatTime(data.time_of_apprehension)}
                            />
                            <ReviewField label="Barangay" value={data.barangay} />
                            <ReviewField label="Sitio" value={data.sitio} />
                            <ReviewField label="Land Class" value={data.area} />
                            <ReviewField
                                label={isTurnedOver ? 'Turn-Over Site Coordinates' : 'Apprehension Site Coordinates'}
                                value={data.coordinates}
                                mono
                            />
                            <ReviewField
                                label={isTurnedOver ? 'Turning-Over Party' : 'Apprehending Party'}
                                value={data.apprehending_parties.filter((p) => p.trim()).join('; ')}
                            />
                            {!isTurnedOver && data.initial_custodian_name && (
                                <ReviewField label="Initial Custodian" value={data.initial_custodian_name} wide />
                            )}
                        </dl>
                    </CardContent>
                </Card>

                {/* Location map */}
                {data.coordinates && (
                    <Card className="border-0 shadow-sm">
                        <CardHeader className="border-b border-gray-100">
                            <CardTitle className="text-base">Location</CardTitle>
                        </CardHeader>
                        <CardContent className="pt-4">
                            <IncidentLocationMap
                                coordinates={data.coordinates}
                                placeName={data.place_of_apprehension}
                                areaName={data.area}
                            />
                        </CardContent>
                    </Card>
                )}

                {/* Claimant */}
                {!isTurnedOver && (
                    <Card className="border-0 shadow-sm">
                        <CardHeader className="flex flex-row items-start justify-between gap-3 border-b border-gray-100">
                            <div>
                                <CardTitle className="text-base">Claimant</CardTitle>
                                <p className="text-sm text-gray-600">
                                    {data.has_claimant
                                        ? 'A claimant/offender has come forward regarding this apprehension.'
                                        : 'No claimant came forward.'}
                                </p>
                            </div>
                            <EditButton to={2} />
                        </CardHeader>
                        <CardContent className="space-y-4 pt-4">
                            {data.has_claimant ? (
                                data.claimants.map((c, i) => (
                                    <div key={i} className="space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-4">
                                        <span className="text-sm font-semibold text-gray-700">Claimant {i + 1}</span>
                                        <dl className="grid gap-4 sm:grid-cols-2">
                                            <ReviewField label="Claimant / Offender Name" value={c.name} />
                                            <ReviewField label="Claimant Address" value={c.address} />
                                            <ReviewField label="Date of Birth" value={c.date_of_birth ? formatDob(c.date_of_birth) : ''} />
                                            <ReviewField
                                                label="Valid ID"
                                                value={[c.id_type, c.id_number].filter(Boolean).join(' · ')}
                                            />
                                        </dl>
                                    </div>
                                ))
                            ) : (
                                <p className="text-sm text-gray-600">
                                    Recorded as <span className="font-semibold text-amber-700">abandoned</span>. This proceeds
                                    toward automatic confiscation per DAO 97-32.
                                </p>
                            )}
                        </CardContent>
                    </Card>
                )}

                {/* Legal case */}
                {!isTurnedOver && (
                    <Card className="border-0 border-amber-100 shadow-sm">
                        <CardHeader className="flex flex-row items-start justify-between gap-3 rounded-t-lg border-b border-amber-100 bg-amber-50">
                            <div>
                                <CardTitle className="text-base">Legal Case</CardTitle>
                                <p className="text-sm text-gray-600">Applies to all items in this incident.</p>
                            </div>
                            <EditButton to={2} />
                        </CardHeader>
                        <CardContent className="pt-4">
                            <dl className="grid gap-4 sm:grid-cols-2">
                                <ReviewField label="Court / Prosecutor Case Filed" value={data.has_ongoing_case ? 'Yes' : 'No'} />
                                {data.has_ongoing_case && data.cases
                                    .filter((c) => c.case_number || c.charge || c.court_branch || c.next_hearing_date)
                                    .map((c, i) => (
                                        <ReviewField key={i} wide label={`Case ${i + 1}`}
                                            value={[c.case_number, c.charge, c.court_branch, c.next_hearing_date && `Hearing ${c.next_hearing_date}`]
                                                .filter(Boolean).join(' · ')} />
                                    ))}
                                <ReviewField
                                    label="Confiscation / Forfeiture Order"
                                    value={
                                        data.has_confiscation_order
                                            ? data.has_confiscation_order_file
                                                ? `Issued · ${data.has_confiscation_order_file.name}`
                                                : 'Order flagged, file not yet uploaded'
                                            : 'No confiscation order'
                                    }
                                />
                            </dl>
                        </CardContent>
                    </Card>
                )}

                {/* Items */}
                <div className="flex items-center justify-between">
                    <div>
                        <h3 className="text-base font-semibold text-gray-900">Items to Record</h3>
                        <p className="text-sm text-gray-600">
                            {data.assets.length} {data.assets.length === 1 ? 'item' : 'items'} · {totalPieces}{' '}
                            {totalPieces === 1 ? 'piece' : 'pieces'}
                        </p>
                    </div>
                    <EditButton to={3} />
                </div>

                {data.assets.map((asset, ai) => {
                    const cols = columnsFor(asset.type);
                    const { totalBdFt, totalCuM, totalVal, totalPieces: itemPieces } = assetTotals(asset);

                    return (
                        <Card key={ai} className="border-0 shadow-sm">
                            <CardHeader className="border-b border-gray-100">
                                <CardTitle className="text-base">
                                    Item {ai + 1}: {labelFor(types, asset.type)}
                                    <span className="ml-2 text-xs font-normal text-gray-500">
                                        ({itemPieces} {itemPieces === 1 ? 'piece' : 'pieces'})
                                    </span>
                                </CardTitle>
                                {!isTurnedOver && (
                                    <p className="text-sm text-gray-600">Apprehending Agency: {asset.apprehending_agency || '—'}</p>
                                )}
                            </CardHeader>
                            <CardContent className="space-y-4 pt-4">
                                {/* Desktop table */}
                                <div className="hidden overflow-x-auto rounded-md border border-gray-200 sm:block">
                                    <table className="min-w-full divide-y divide-gray-200 text-sm">
                                        <thead className="bg-gray-50">
                                            <tr>
                                                <th className="px-3 py-2 text-left font-medium text-gray-500">Pieces</th>
                                                {cols.map((c) => (
                                                    <th
                                                        key={c.header}
                                                        className={`whitespace-nowrap px-3 py-2 font-medium text-gray-500 ${c.right ? 'text-right' : 'text-left'}`}
                                                    >
                                                        {c.header}
                                                    </th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-100 bg-white">
                                            {asset.pieces.map((piece, pi) => {
                                                const q = pieceQty(piece);
                                                return (
                                                    <tr key={pi} className="align-top">
                                                        <td className="whitespace-nowrap px-3 py-2 text-gray-500">
                                                            {pieceRange(asset.pieces, pi)}
                                                        </td>
                                                        {cols.map((c) => (
                                                            <td
                                                                key={c.header}
                                                                className={`px-3 py-2 text-gray-700 ${c.right ? 'whitespace-nowrap text-right tabular-nums' : ''}`}
                                                            >
                                                                {c.cell(piece, q)}
                                                            </td>
                                                        ))}
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>

                                {/* Mobile cards */}
                                <div className="space-y-3 sm:hidden">
                                    {asset.pieces.map((piece, pi) => {
                                        const q = pieceQty(piece);
                                        return (
                                            <div key={pi} className="rounded-lg border border-gray-200 bg-gray-50 p-4">
                                                <span className="text-sm font-semibold text-gray-700">
                                                    {q > 1 ? `Pieces ${pieceRange(asset.pieces, pi)} (×${q})` : `Piece ${pieceRange(asset.pieces, pi)}`}
                                                </span>
                                                <dl className="mt-3 grid grid-cols-2 gap-3">
                                                    {cols.map((c) => (
                                                        <div key={c.header} className="min-w-0 break-words">
                                                            <dt className="text-xs text-gray-500">{c.header}</dt>
                                                            <dd className="mt-0.5 text-sm text-gray-900">{c.cell(piece, q)}</dd>
                                                        </div>
                                                    ))}
                                                </dl>
                                            </div>
                                        );
                                    })}
                                </div>

                                {asset.type === 'log' && itemPieces > 1 && (
                                    <div className="flex flex-wrap gap-4 rounded-lg border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm">
                                        <div className="flex items-center gap-1.5 text-emerald-800">
                                            <Calculator className="h-3.5 w-3.5 shrink-0" />
                                            <span className="font-semibold">Totals:</span>
                                        </div>
                                        <span className="text-emerald-700"><span className="font-medium">{num(totalBdFt)}</span> bd.ft</span>
                                        <span className="text-emerald-700"><span className="font-medium">{num(totalCuM, 4)}</span> cu.m</span>
                                        {totalVal > 0 && (
                                            <span className="text-emerald-700"><span className="font-medium">{money(totalVal)}</span></span>
                                        )}
                                        <span className="ml-auto text-xs text-emerald-600">{itemPieces} pieces</span>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    );
                })}
            </div>
        );
    }

    // ── Can proceed per step ─────────────────────────────────────────────────

    const nextDisabled =
        (step === 1 && !canProceedStep1()) ||
        (step === 2 && !canProceedStep2()) ||
        (step === 3 && !canProceedStep3());

    const nextLabel =
        step === 1 ? 'Set Incident Details' :
        step === 2 ? 'Add Assets & Pieces' :
        step === 3 ? 'Review' : 'Record Incident';

    // ── Render ───────────────────────────────────────────────────────────────

    const title = data.intake_mode === 'turned_over' ? 'MES Turn-Over Intake' : 'MES Apprehension Intake';

    return (
        <AuthenticatedLayout
            header={
                <div className="flex items-center justify-between">
                    <h2 className="text-xl font-semibold text-gray-800">{title}</h2>
                    <button
                        type="button"
                        onClick={() => {
                            if (confirm('Discard this draft and start over?')) {
                                try { localStorage.removeItem(DRAFT_KEY); } catch {}
                                window.location.reload();
                            }
                        }}
                        className="text-xs font-medium text-gray-400 hover:text-red-600 transition"
                    >
                        Discard Draft
                    </button>
                </div>
            }
        >
            <Head title={data.intake_mode === 'turned_over' ? 'New Turn-Over Intake' : 'New Apprehension Intake'} />
            <style>{HIGHLIGHT_CSS}</style>

            <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-6">
                <MultiStepWizard
                    variant="detailed"
                    steps={STEPS}
                    currentIndex={step - 1}
                    onBack={() => setStep((s) => s - 1)}
                    onNext={handleNext}
                    nextLabel={nextLabel}
                    finishLabel="Confirm & Record"
                    processingLabel="Recording…"
                    nextDisabled={nextDisabled}
                    processing={processing}
                    nextClassName={nextTarget === 'next_btn' ? 'nf-highlight' : undefined}
                    cancelHref={route('assets.index')}
                >
                    {step === 1 && renderStep1()}
                    {step === 2 && renderStep2()}
                    {step === 3 && renderStep3()}
                    {step === 4 && renderStep4()}
                </MultiStepWizard>
            </div>

            <CoordinatesPickerModal
                show={showCoordinatesPicker}
                onClose={() => setShowCoordinatesPicker(false)}
                onSelect={(coords) => setData('coordinates', coords)}
                initialCoordinates={data.coordinates}
            />

            {/* Address picker modal */}
            <Modal show={addressPickerIndex !== null} onClose={() => setAddressPickerIndex(null)} maxWidth="sm">
                <div className="p-6 space-y-5">
                    <div>
                        <h2 className="text-base font-semibold text-gray-900">Select Claimant Address</h2>
                        <p className="mt-0.5 text-sm text-gray-500">Choose municipality then barangay.</p>
                    </div>

                    <div className="space-y-2">
                        <Label htmlFor="addr-municipality">Municipality<span className="text-red-500">*</span></Label>
                        <select
                            id="addr-municipality"
                            value={addressMunicipality}
                            onChange={(e) => {
                                setAddressMunicipality(e.target.value);
                                setAddressBarangay(''); // reset barangay when municipality changes
                            }}
                            className={selectClass}
                        >
                            <option value="" disabled>Select municipality…</option>
                            {municipalities.map((m) => (
                                <option key={m.value} value={m.value}>{m.label}</option>
                            ))}
                        </select>
                    </div>

                    <div className="space-y-2">
                        <Label htmlFor="addr-barangay">Barangay<span className="text-red-500">*</span></Label>
                        <select
                            id="addr-barangay"
                            value={addressBarangay}
                            onChange={(e) => setAddressBarangay(e.target.value)}
                            disabled={!addressMunicipality}
                            className={selectClass + (!addressMunicipality ? ' opacity-50 cursor-not-allowed' : '')}
                        >
                            <option value="" disabled>
                                {addressMunicipality ? 'Select barangay…' : 'Select a municipality first'}
                            </option>
                            {(barangaysByMunicipality[addressMunicipality] ?? []).map((b) => (
                                <option key={b} value={b}>{b}</option>
                            ))}
                        </select>
                    </div>

                    <div className="flex justify-end gap-3 pt-1">
                        <Button type="button" variant="outline" onClick={() => setAddressPickerIndex(null)}>Cancel</Button>
                        <Button
                            type="button"
                            disabled={!addressMunicipality || !addressBarangay}
                            onClick={() => {
                                if (addressPickerIndex !== null) {
                                    updateClaimant(addressPickerIndex, { address: `${addressMunicipality}, ${addressBarangay}` });
                                }
                                setAddressPickerIndex(null);
                            }}
                        >
                            Confirm Address
                        </Button>
                    </div>
                </div>
            </Modal>

            {/* Confirm modal */}
            <Modal show={showConfirmModal} onClose={() => setShowConfirmModal(false)} maxWidth="md">
                <div className="p-6">
                    <h2 className="text-lg font-semibold text-gray-900">
                        {data.intake_mode === 'turned_over' ? 'Record Turn-Over?' : 'Record Apprehension?'}
                    </h2>
                    <p className="mt-1 text-sm text-gray-600">
                        This will save the incident. You can edit it afterwards if needed.
                    </p>
                    <div className="mt-6 flex justify-end gap-3">
                        <Button type="button" variant="outline" onClick={() => setShowConfirmModal(false)}>
                            Go Back
                        </Button>
                        <Button type="button" onClick={confirmAndSubmit} disabled={processing}>
                            {processing ? 'Recording…' : 'Confirm & Record'}
                        </Button>
                    </div>
                </div>
            </Modal>

            {/* Draft restore modal */}
            <Modal show={showRestoreDraft} onClose={() => setShowRestoreDraft(false)} maxWidth="sm">
                <div className="p-6">
                    <h2 className="text-base font-semibold text-gray-900">Restore unsaved draft?</h2>
                    <p className="mt-1 text-sm text-gray-600">
                        You have an unfinished intake form. Would you like to continue where you left off?
                    </p>
                    <div className="mt-5 flex justify-end gap-3">
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                                try { localStorage.removeItem(DRAFT_KEY); } catch {}
                                setShowRestoreDraft(false);
                            }}
                        >
                            Start Fresh
                        </Button>
                        <Button
                            type="button"
                            onClick={() => {
                                if (savedDraft) {
                                    setData({
                                        ...savedDraft.data,
                                        time_of_apprehension: savedDraft.data.time_of_apprehension ?? '',
                                        barangay: savedDraft.data.barangay ?? '',
                                        sitio: savedDraft.data.sitio ?? '',
                                        claimants: Array.isArray(savedDraft.data.claimants) && savedDraft.data.claimants.length
                                            ? savedDraft.data.claimants.map(({ contact_number, ...c }: any) => ({ ...emptyClaimant(), ...c }))
                                            : [emptyClaimant()],
                                        has_confiscation_order_file: null,
                                        // Drafts saved before case rows existed have no `cases`.
                                        has_ongoing_case: savedDraft.data.cases
                                            ? savedDraft.data.has_ongoing_case
                                            : (savedDraft.data.has_ongoing_case ? true : null),
                                        cases: savedDraft.data.cases ?? [emptyCase()],
                                        assets: (savedDraft.data.assets ?? []).map((a) => ({
                                            ...a,
                                            pieces: a.pieces.map((p) => ({
                                                ...p,
                                                quantity: p.quantity ? String(p.quantity) : '1',
                                                estimated_value_manual: p.estimated_value_manual ?? (!!p.estimated_value && !p.estimated_value_auto),
                                            })),
                                        })),
                                    });
                                    setStep(savedDraft.step);
                                }
                                setShowRestoreDraft(false);
                            }}
                        >
                            Restore Draft
                        </Button>
                    </div>
                </div>
            </Modal>
        </AuthenticatedLayout>
    );
}