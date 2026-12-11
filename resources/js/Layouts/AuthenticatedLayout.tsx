import ApplicationLogo from '@/Components/ApplicationLogo';
import Dropdown from '@/Components/Dropdown';
import NotificationBell from '@/Components/shared/NotificationBell';
import { Link, usePage, usePoll } from '@inertiajs/react';
import { PropsWithChildren, ReactNode, useEffect, useState } from 'react';
import { PageProps } from '@/types';
import {
    LayoutDashboard,
    Package,
    QrCode,
    Trash2,
    FileBarChart2,
    History,
    ChevronDown,
    LogOut,
    Menu,
    X,
    ClipboardPlus,
    PanelLeftClose,
    PanelLeftOpen,
    UserRoundCog,
    Settings,
    Info,
    Receipt,
    CircleCheck,
    User,
    Tag,
    HardDrive,
} from 'lucide-react';

function hasPermission(permissions: string[], permission: string): boolean {
    return permissions.includes(permission);
}

type NavItem = {
    href: string;
    label: string;
    active: boolean;
    show: boolean;
    icon: ReactNode;
    count: number;
};

type NavSection = {
    label: string;
    items: NavItem[];
};

const SIDEBAR_COLLAPSED_KEY = 'logtrack-sidebar-collapsed';

export default function Authenticated({
    header,
    children,
}: PropsWithChildren<{ header?: ReactNode }>) {
    usePoll(15000, { only: ['notifications', 'sidebarTaskCounts'] });
    const { auth, flash, sidebarTaskCounts } = usePage<PageProps>().props;
    const user = auth.user!;
    const permissions = user.permissions ?? [];

    const [showingNavigationDropdown, setShowingNavigationDropdown] = useState(false);
    const [showingAccountMenu, setShowingAccountMenu] = useState(false);
    const [collapsed, setCollapsed] = useState(false);
    const [successToast, setSuccessToast] = useState<string | null>(null);
    const [settingsOpen, setSettingsOpen] = useState<boolean>(
        () =>
            route().current('settings.*') ||
            route().current('users.*') ||
            route().current('market-prices.*') ||
            route().current('about')
    );

    useEffect(() => {
        const stored = window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
        if (stored === '1') setCollapsed(true);
    }, []);

    useEffect(() => {
        if (!flash?.success) return;
        setSuccessToast(flash.success);
        const timeout = window.setTimeout(() => setSuccessToast(null), 5000);
        return () => window.clearTimeout(timeout);
    }, [flash?.success]);

    function toggleCollapsed() {
        setCollapsed((prev) => {
            const next = !prev;
            window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
            return next;
        });
    }

    const iconClass = 'h-[18px] w-[18px] shrink-0';

    const sections: NavSection[] = [
        {
            label: 'Overview',
            items: [
                {
                    href: route('dashboard'),
                    label: 'Dashboard',
                    active: route().current('dashboard'),
                    show: true,
                    icon: <LayoutDashboard className={iconClass} />,
                    count: 0,
                },
            ],
        },
        {
            label: 'Assets',
            items: [
                {
                    href: route('assets.index'),
                    label: 'Assets',
                    active: route().current('assets.*') && !route().current('assets.jev.*'),
                    show: hasPermission(permissions, 'assets.view'),
                    icon: <Package className={iconClass} />,
                    count: sidebarTaskCounts?.assets ?? 0,
                },
                {
                    href: route('incidents.create'),
                    label: 'New Incident',
                    active: route().current('incidents.*'),
                    show: hasPermission(permissions, 'incidents.create'),
                    icon: <ClipboardPlus className={iconClass} />,
                    count: 0,
                },
                {
                    href: route('scan.index'),
                    label: 'Tag Scanner',
                    active: route().current('scan.*'),
                    show: hasPermission(permissions, 'assets.scan'),
                    icon: <QrCode className={iconClass} />,
                    count: 0,
                },
                {
                    href: route('jev.index'),
                    label: 'JEV',
                    active: route().current('jev.*') || route().current('assets.jev.*'),
                    show: hasPermission(permissions, 'jev.view'),
                    icon: <Receipt className={iconClass} />,
                    count: sidebarTaskCounts?.jev ?? 0,
                },
                {
                    href: route('disposals.index'),
                    label: 'Disposals',
                    active: route().current('disposals.*'),
                    show: hasPermission(permissions, 'disposals.view'),
                    icon: <Trash2 className={iconClass} />,
                    count: sidebarTaskCounts?.disposals ?? 0,
                },
            ],
        },
        {
            label: 'Reports',
            items: [
                {
                    href: route('reports.index'),
                    label: 'Reports',
                    active: route().current('reports.*'),
                    show: hasPermission(permissions, 'reports.view'),
                    icon: <FileBarChart2 className={iconClass} />,
                    count: 0,
                },
                {
                    href: route('audit-logs.index'),
                    label: 'Audit Logs',
                    active: route().current('audit-logs.*'),
                    show: hasPermission(permissions, 'audit.view'),
                    icon: <History className={iconClass} />,
                    count: 0,
                },
            ],
        },
    ]
        .map((section) => ({
            ...section,
            items: section.items.filter((item) => item.show),
        }))
        .filter((section) => section.items.length > 0);

    const isSettingsActive =
        route().current('settings.*') ||
        route().current('users.*') ||
        route().current('market-prices.*') ||
        route().current('about');

    // Show the Administration group if the user has any admin permission
    const showSettings =
        hasPermission(permissions, 'users.manage') ||
        hasPermission(permissions, 'market_prices.manage') ||
        hasPermission(permissions, 'backup.run');

    const settingsChildren: { href: string; label: string; active: boolean; show: boolean; icon?: ReactNode }[] = [
        {
            href: route('users.index'),
            label: 'Users',
            active: route().current('users.*'),
            show: hasPermission(permissions, 'users.manage'),
            icon: <User className={iconClass} />,
        },
        {
            href: route('market-prices.index'),
            label: 'Market Prices',
            active: route().current('market-prices.*'),
            show: hasPermission(permissions, 'market_prices.manage'),
            icon: <Tag className={iconClass} />,
        },
        {
            // System Admin only
            href: route('settings.backup'),
            label: 'Backup',
            active: route().current('settings.backup'),
            show: hasPermission(permissions, 'backup.run'),
            icon: <HardDrive className={iconClass} />,
        },
        {
            href: route('about'),
            label: 'About',
            active: route().current('about'),
            show: true,
            icon: <Info className={iconClass} />,
        },
    ].filter((i) => i.show);

    return (
        <div className="min-h-screen bg-gray-50">
            {/* Mobile top bar */}
            <div className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-gray-200 bg-white px-4 lg:hidden">
                <Link href={route('dashboard')} className="flex items-center gap-3">
                    <ApplicationLogo className="block h-8 w-auto fill-current text-emerald-800" />
                    <span className="flex flex-col leading-tight">
                        <span className="text-sm font-bold text-emerald-900">ForesTrack</span>
                        <span className="text-[10px] font-medium uppercase tracking-wide text-gray-400">
                            DENR-PENRO Catanduanes
                        </span>
                    </span>
                </Link>
                <div className="flex items-center gap-1">
                    <NotificationBell />
                    <button
                        onClick={() => setShowingNavigationDropdown(true)}
                        className="inline-flex items-center justify-center rounded-md p-2 text-gray-500 hover:bg-gray-100"
                        aria-label="Open menu"
                    >
                        <Menu className="h-6 w-6" />
                    </button>
                </div>
            </div>

            {/* Mobile backdrop */}
            {showingNavigationDropdown && (
                <div
                    className="fixed inset-0 z-40 bg-gray-900/40 lg:hidden"
                    onClick={() => setShowingNavigationDropdown(false)}
                />
            )}

            <div className="flex min-h-screen flex-col lg:flex-row">
                <aside
                    className={
                        'fixed inset-y-0 left-0 z-50 flex w-72 flex-col overflow-visible border-r border-gray-200 bg-white transition-transform duration-300 ease-in-out ' +
                        (showingNavigationDropdown ? 'translate-x-0' : '-translate-x-full') +
                        ' lg:sticky lg:top-0 lg:relative lg:h-screen lg:translate-x-0 lg:transition-[width] lg:duration-200 lg:ease-in-out ' +
                        (collapsed ? 'lg:w-20' : 'lg:w-65')
                    }
                >
                    {/* Collapse toggle — desktop only */}
                    <button
                        onClick={toggleCollapsed}
                        className="absolute right-0 top-6 z-10 hidden h-7 w-7 translate-x-1/2 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-500 shadow-sm transition hover:bg-gray-50 hover:text-emerald-700 lg:flex"
                        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    >
                        {collapsed ? (
                            <PanelLeftOpen className="h-3.5 w-3.5" />
                        ) : (
                            <PanelLeftClose className="h-3.5 w-3.5" />
                        )}
                    </button>

                    {/* Logo */}
                    <div className={'flex h-16 items-center justify-between px-4 lg:h-20 ' + (collapsed ? 'lg:justify-center lg:px-3' : 'lg:px-6')}>
                        <Link
                            href={route('dashboard')}
                            className={'flex items-center gap-3 overflow-hidden ' + (collapsed ? 'lg:gap-0' : '')}
                        >
                            <ApplicationLogo className="block h-9 w-auto shrink-0 fill-current text-emerald-800" />
                            <span
                                className={
                                    'flex flex-col leading-tight whitespace-nowrap ' +
                                    (collapsed ? 'lg:hidden' : '')
                                }
                            >
                                <span className="text-sm font-bold text-emerald-900">ForesTrack</span>
                                <span className="text-[11px] font-medium uppercase tracking-wide text-gray-400">
                                    DENR-PENRO Catanduanes
                                </span>
                            </span>
                        </Link>

                        <div className="flex items-center lg:hidden">
                            <button
                                onClick={() => setShowingNavigationDropdown(false)}
                                className="inline-flex items-center justify-center rounded-md p-2 text-gray-400 transition duration-150 ease-in-out hover:bg-gray-100 hover:text-gray-500 focus:outline-none"
                                aria-label="Close menu"
                            >
                                <X className="h-6 w-6" />
                            </button>
                        </div>
                    </div>

                    {/* Nav sections */}
                    <nav className="flex-1 space-y-6 overflow-y-auto px-4 py-6 lg:px-4 lg:pb-8">
                        {sections.map((section) => (
                            <div key={section.label}>
                                <p
                                    className={
                                        'mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-gray-400 ' +
                                        (collapsed ? 'lg:hidden' : '')
                                    }
                                >
                                    {section.label}
                                </p>
                                <div className="space-y-1">
                                    {section.items.map((item) => (
                                        <Link
                                            key={item.href}
                                            href={item.href}
                                            onClick={() => setShowingNavigationDropdown(false)}
                                            title={collapsed ? item.label : undefined}
                                            aria-label={item.count > 0 ? `${item.label}, ${item.count} pending tasks` : undefined}
                                            className={
                                                'relative flex items-center gap-3 rounded-md border-l-[3px] py-2 pl-[9px] pr-3 text-sm font-medium transition duration-150 ease-in-out ' +
                                                (collapsed ? 'lg:justify-center lg:gap-0 lg:pl-[9px] lg:pr-[9px]' : '') +
                                                ' ' +
                                                (item.active
                                                    ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                                                    : 'border-transparent text-gray-600 hover:bg-gray-50 hover:text-emerald-700')
                                            }
                                        >
                                            {item.icon}
                                            <span className={collapsed ? 'lg:hidden' : ''}>{item.label}</span>
                                            {item.count > 0 && (
                                                <span
                                                    aria-hidden="true"
                                                    className={
                                                        'flex min-w-5 items-center justify-center rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-rose-700 ' +
                                                        (collapsed ? 'lg:absolute lg:right-1 lg:top-0 lg:min-w-4 lg:px-1' : 'ml-auto')
                                                    }
                                                >
                                                    {item.count > 99 ? '99+' : item.count}
                                                </span>
                                            )}
                                        </Link>
                                    ))}
                                </div>
                            </div>
                        ))}

                        {/* Administration — collapsible settings group */}
                        {showSettings && (
                            <div>
                                <p className={'mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-gray-400 ' + (collapsed ? 'lg:hidden' : '')}>
                                    Administration
                                </p>
                                <div className="space-y-1">
                                    <button
                                        type="button"
                                        onClick={() => setSettingsOpen((v) => !v)}
                                        title={collapsed ? 'Settings' : undefined}
                                        className={
                                            'flex w-full items-center gap-3 rounded-md border-l-[3px] py-2 pl-[9px] pr-3 text-sm font-medium transition duration-150 ease-in-out ' +
                                            (collapsed ? 'lg:justify-center lg:gap-0 lg:pl-[9px] lg:pr-[9px]' : '') +
                                            ' ' +
                                            (isSettingsActive
                                                ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                                                : 'border-transparent text-gray-600 hover:bg-gray-50 hover:text-emerald-700')
                                        }
                                    >
                                        <Settings className={iconClass} />
                                        <span className={collapsed ? 'lg:hidden' : ''}>Settings</span>
                                        {!collapsed && (
                                            <ChevronDown
                                                className={
                                                    'ml-auto h-3.5 w-3.5 shrink-0 transition-transform duration-200 ' +
                                                    (settingsOpen ? 'rotate-180' : '')
                                                }
                                            />
                                        )}
                                    </button>

                                    {settingsOpen && !collapsed && (
                                        <div className="ml-4 space-y-1 border-l border-gray-100 pl-3">
                                            {settingsChildren.map((child) => (
                                                <Link
                                                    key={child.href}
                                                    href={child.href}
                                                    onClick={() => setShowingNavigationDropdown(false)}
                                                    className={
                                                        'flex items-center gap-3 rounded-md py-1.5 px-2 text-sm font-medium transition duration-150 ease-in-out ' +
                                                        (child.active
                                                            ? 'text-emerald-700 bg-emerald-50'
                                                            : 'text-gray-600 hover:bg-gray-50 hover:text-emerald-700')
                                                    }
                                                >
                                                    {'icon' in child && child.icon}
                                                    {child.label}
                                                </Link>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </nav>

                    {/* ── Account — desktop ── */}
                    <div className={'hidden border-t border-gray-100 lg:block ' + (collapsed ? 'px-2 py-3' : 'px-3 py-3')}>
                        <Dropdown>
                            <Dropdown.Trigger>
                                {collapsed ? (
                                    <button
                                        type="button"
                                        title={user.name}
                                        className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-50 text-sm font-medium text-emerald-800 hover:bg-emerald-100 transition"
                                    >
                                        {user.name.charAt(0).toUpperCase()}
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition hover:bg-gray-50"
                                    >
                                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-sm font-medium text-emerald-800">
                                            {user.name.charAt(0).toUpperCase()}
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-sm font-medium text-gray-900">{user.name}</span>
                                            <span className="block truncate text-xs text-gray-400">{user.roles?.join(', ')}</span>
                                        </span>
                                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                                    </button>
                                )}
                            </Dropdown.Trigger>

                            <Dropdown.Content
                                align="left"
                                width="60"
                                direction="up"
                                contentClasses="bg-white shadow-lg ring-1 ring-gray-100 rounded-xl overflow-hidden p-0"
                            >
                                <div className="px-4 py-3 border-b border-gray-100">
                                    <div className="flex items-center gap-2.5">
                                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-sm font-medium text-emerald-800">
                                            {user.name.charAt(0).toUpperCase()}
                                        </span>
                                        <div className="min-w-0">
                                            <p className="truncate text-sm font-medium text-gray-900">{user.name}</p>
                                            <p className="truncate text-xs text-gray-400">{user.email}</p>
                                        </div>
                                    </div>
                                </div>

                                <div className="p-1">
                                    <Dropdown.Link
                                        href={route('profile.edit')}
                                        className="flex items-center gap-2.5 rounded-md px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                                    >
                                        <UserRoundCog className="h-4 w-4 text-gray-600 shrink-0" />
                                        Profile
                                    </Dropdown.Link>
                                    <Dropdown.Link
                                        href={route('about')}
                                        className="flex items-center gap-2.5 rounded-md px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                                    >
                                        <Info className="h-4 w-4 text-gray-600 shrink-0" />
                                        About
                                    </Dropdown.Link>
                                </div>

                                <div className="border-t border-gray-100 p-1">
                                    <Dropdown.Link
                                        href={route('logout')}
                                        method="post"
                                        as="button"
                                        className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm text-red-600 hover:bg-red-50 transition-colors"
                                    >
                                        <LogOut className="h-4 w-4 shrink-0" />
                                        Log out
                                    </Dropdown.Link>
                                </div>
                            </Dropdown.Content>
                        </Dropdown>
                    </div>

                    {/* ── Account — mobile ── */}
                    <div className="border-t border-gray-100 lg:hidden">
                        <button
                            type="button"
                            onClick={() => setShowingAccountMenu((prev) => !prev)}
                            className="flex w-full items-center gap-2.5 px-4 py-3.5 text-left hover:bg-gray-50 transition-colors"
                        >
                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-sm font-medium text-emerald-800">
                                {user.name.charAt(0).toUpperCase()}
                            </span>
                            <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium text-gray-900">{user.name}</p>
                                <p className="truncate text-xs text-gray-400">{user.email}</p>
                            </div>
                            <ChevronDown
                                className={
                                    'h-4 w-4 shrink-0 text-gray-400 transition-transform duration-200 ' +
                                    (showingAccountMenu ? 'rotate-180' : '')
                                }
                            />
                        </button>

                        {showingAccountMenu && (
                            <>
                                <div className="border-t border-gray-100 p-1">
                                    <Link
                                        href={route('profile.edit')}
                                        className="flex items-center gap-2.5 rounded-md px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                                    >
                                        <UserRoundCog className="h-4 w-4 text-gray-600 shrink-0" />
                                        Profile
                                    </Link>
                                    <Link
                                        href={route('about')}
                                        className="flex items-center gap-2.5 rounded-md px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                                    >
                                        <Info className="h-4 w-4 text-gray-600 shrink-0" />
                                        About
                                    </Link>
                                </div>

                                <div className="border-t border-gray-100 p-1">
                                    <Link
                                        method="post"
                                        href={route('logout')}
                                        as="button"
                                        className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm text-red-600 hover:bg-red-50 transition-colors"
                                    >
                                        <LogOut className="h-4 w-4 shrink-0" />
                                        Log out
                                    </Link>
                                </div>
                            </>
                        )}
                    </div>
                </aside>

                <div className="flex-1">
                    <div className="sticky top-0 z-20 bg-white">
                        <div className="hidden items-center justify-end border-b border-gray-200 bg-white px-6 py-2 lg:flex">
                            <NotificationBell />
                        </div>
                    </div>

                    {header && (
                        <header className="border-b border-gray-200 bg-white shadow-sm">
                            <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">{header}</div>
                        </header>
                    )}

                    {successToast && (
                        <div
                            role="status"
                            aria-live="polite"
                            className="fixed right-4 top-20 z-50 flex max-w-sm items-start gap-3 rounded-lg border border-emerald-200 bg-white px-4 py-3 text-sm text-emerald-800 shadow-lg"
                        >
                            <CircleCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
                            <span className="flex-1">{successToast}</span>
                            <button
                                type="button"
                                aria-label="Dismiss success message"
                                onClick={() => setSuccessToast(null)}
                                className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
                            >
                                <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                        </div>
                    )}
                    {flash?.error && (
                        <div className="border-b border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                            {flash.error}
                        </div>
                    )}
                    {flash?.info && (
                        <div className="border-b border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800 flex items-center gap-2">
                            <span>ℹ️</span>
                            {flash.info}
                        </div>
                    )}

                    <main className="py-6">{children}</main>
                </div>
            </div>
        </div>
    );
}