import { Button } from "@/Components/ui/button";
import { Input } from "@/Components/ui/input";
import { Label } from "@/Components/ui/label";
import InputError from "@/Components/InputError";
import { Plus, X } from "lucide-react";

export const MAX_CASES = 20;

export interface CaseRow {
    id?: number;
    case_number: string;
    charge: string;
    court_branch: string;
    next_hearing_date: string;
    case_outcome?: string;
}

export function emptyCase(): CaseRow {
    return { case_number: "", charge: "", court_branch: "", next_hearing_date: "" };
}

interface Props {
    cases: CaseRow[];
    onChange: (cases: CaseRow[]) => void;
    errors: Record<string, string | undefined>;
    showOutcome?: boolean;
}

const FIELDS = [
    { key: "case_number", label: "Case Number", placeholder: "e.g. Crim. Case No. 2026-001", type: "text" },
    { key: "charge", label: "Charge / Offense", placeholder: "e.g. Violation of PD 705, Sec. 77", type: "text" },
    { key: "court_branch", label: "Court / Branch or Prosecutor's Office", placeholder: "e.g. RTC Branch 43, Virac", type: "text" },
    { key: "next_hearing_date", label: "Next Hearing Date", placeholder: "", type: "date" },
] as const;

/** Repeatable case forms, shared by incident intake and the asset page. */
export function CaseListFields({ cases, onChange, errors, showOutcome = false }: Props) {
    const fields = showOutcome
        ? [...FIELDS, { key: "case_outcome", label: "Case Outcome", placeholder: "e.g. Convicted, Acquitted, Settled", type: "text" } as const]
        : FIELDS;

    return (
        <div className="space-y-3">
            {cases.map((c, i) => (
                <div key={c.id ?? `new-${i}`} className="space-y-3 rounded-md border border-gray-200 bg-gray-50 p-3">
                    <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold text-gray-700">Case {i + 1}</span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => onChange(cases.filter((_, idx) => idx !== i))}
                        >
                            <X className="mr-1 h-3.5 w-3.5" />
                            Remove
                        </Button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        {fields.map((f) => (
                            <div key={f.key} className="space-y-1.5">
                                <Label htmlFor={`case-${i}-${f.key}`}>{f.label}</Label>
                                <Input
                                    id={`case-${i}-${f.key}`}
                                    type={f.type}
                                    placeholder={f.placeholder}
                                    value={c[f.key] ?? ""}
                                    onChange={(e) =>
                                        onChange(cases.map((row, idx) => (idx === i ? { ...row, [f.key]: e.target.value } : row)))
                                    }
                                />
                                <InputError message={errors[`cases.${i}.${f.key}`]} />
                            </div>
                        ))}
                    </div>
                </div>
            ))}
            <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={cases.length >= MAX_CASES}
                onClick={() => onChange([...cases, emptyCase()])}
            >
                <Plus className="mr-1 h-3.5 w-3.5" />
                {cases.length ? "Add another case" : "Add case"}
            </Button>
            <InputError message={errors.cases} />
        </div>
    );
}