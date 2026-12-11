export const todayLocal = () => new Date().toLocaleDateString('en-CA');

export function formatDob(v?: string | null): string {
    if (!v) return 'Not provided';
    const [y, m, d] = v.slice(0, 10).split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-PH', { dateStyle: 'medium' });
}