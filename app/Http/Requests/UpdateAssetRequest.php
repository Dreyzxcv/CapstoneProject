<?php

namespace App\Http\Requests;

use App\Enums\AssetMode;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class UpdateAssetRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user()->can('update', $this->route('asset'));
    }

    public function rules(): array
    {
        return [
            // Asset-level
            'location_apprehended'   => ['required', 'string', 'max:255'],
            'apprehending_agency'    => ['required', 'string', 'max:255'],
            'mode'                   => ['required', Rule::enum(AssetMode::class)],
            'has_ongoing_case'       => ['boolean'],
            'has_confiscation_order' => ['boolean'],

            'date_of_apprehension'   => ['nullable', 'date_format:Y-m-d'],
            'place_of_apprehension'  => ['nullable', Rule::enum(\App\Enums\Municipality::class)],
            'area'                   => ['nullable', Rule::in(['Timberland', 'Protected Area', 'Alienable & Disposable'])],
            'time_of_apprehension' => [
                'sometimes',
                Rule::requireIf(fn () => filled($this->existingIncident()?->time_of_apprehension)),
                'nullable', 'date_format:H:i',
            ],
            'barangay' => [
                'sometimes',
                Rule::requireIf(fn () => filled($this->existingIncident()?->barangay)),
                'nullable', 'string', 'max:255',
                Rule::in($this->barangayOptions()),
            ],
            'sitio' => ['nullable', 'string', 'max:255'],
            'coordinates'            => ['nullable', 'string', 'max:100'],
            'apprehending_party'     => ['nullable', 'string', 'max:500'],
            'has_claimant' => ['boolean'],
            'claimants' => [
                Rule::requiredIf(fn () => $this->claimantsRequired()),
                'nullable', 'array', 'max:20',
            ],
            'claimants.*.name' => [
                Rule::requiredIf(fn () => $this->claimantsRequired()),
                'nullable', 'string', 'max:255',
            ],
            'claimants.*.address' => [
                Rule::requiredIf(fn () => $this->claimantsRequired()),
                'nullable', 'string', 'max:500',
            ],
            'claimants.*.id' => ['nullable', 'integer'],
            'claimants.*.date_of_birth' => [
                Rule::requiredIf(fn () => $this->claimantsRequired()),
                'nullable', 'date_format:Y-m-d', 'before:today', 'after:1900-01-01',
            ],
            'claimants.*.id_type'        => ['nullable', 'string', 'max:100'],
            'claimants.*.id_number'      => ['nullable', 'string', 'max:100'],
        ];
    }

    protected function claimantsRequired(): bool
    {
        return $this->boolean('has_claimant') && $this->input('mode') !== 'turned_over';
    }

    protected function existingIncident()
    {
        return $this->route('asset')?->incident;
    }

    protected function barangayOptions(): array
    {
        $municipality = $this->input('place_of_apprehension')
            ?: $this->existingIncident()?->place_of_apprehension;
        $all = config('barangays', []);
        return array_values((array) ($all[$municipality] ?? []));
    }
}