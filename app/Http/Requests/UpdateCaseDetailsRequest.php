<?php
// app/Http/Requests/UpdateCaseDetailsRequest.php

namespace App\Http\Requests;

use App\Models\IncidentCase;
use Illuminate\Foundation\Http\FormRequest;

class UpdateCaseDetailsRequest extends FormRequest
{
    public function authorize(): bool
    {
        $asset = $this->route('asset');

        return ($this->user()?->can('assets.update_case') ?? false)
            && $this->user()->can('editAssetInformation', $asset);
    }

    public function rules(): array
    {
        // Assets linked to an incident edit the shared case list.
        if ($this->route('asset')->incident_id) {
            return [
                'cases'                     => ['present', 'array', 'max:' . IncidentCase::MAX_PER_INCIDENT],
                'cases.*.id'                => ['nullable', 'integer'],
                'cases.*.case_number'       => ['nullable', 'string', 'max:100'],
                'cases.*.charge'            => ['nullable', 'string', 'max:255'],
                'cases.*.court_branch'      => ['nullable', 'string', 'max:255'],
                'cases.*.next_hearing_date' => ['nullable', 'date'],
                'cases.*.case_outcome'      => ['nullable', 'string', 'max:255'],
            ];
        }

        return [
            'case_number' => ['nullable', 'string', 'max:100'],
            'court_branch' => ['nullable', 'string', 'max:255'],
            'next_hearing_date' => ['nullable', 'date'],
            'case_outcome'      => ['nullable', 'string', 'max:255'],
        ];
    }
}