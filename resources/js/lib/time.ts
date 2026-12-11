export function toTimeInputValue(v?: string | null): string {
    return v ? v.slice(0, 5) : '';
}

export function formatTime(v?: string | null): string {
    const t = toTimeInputValue(v);
    if (!t) return '—';
    const [h, m] = t.split(':').map(Number);
    return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}