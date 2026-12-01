<?php

namespace App\Http\Controllers;

use App\Http\Requests\UpdateUserRequest;
use App\Http\Requests\StoreUserRequest;
use App\Support\AreaPermissions;
use App\Http\Requests\UpdateUserPermissionsRequest;
use App\Models\User;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Inertia\Inertia;
use Inertia\Response;
use Spatie\Permission\Models\Role;
use Illuminate\Support\Facades\Password;
use Illuminate\Support\Facades\DB;
use App\Services\AuditLogService;
use Illuminate\Support\Str;
use Throwable;

class UsersController extends Controller
{
    public function index(Request $request): Response
    {
        abort_unless($request->user()?->can('users.manage'), 403);

        $users = User::with(['roles.permissions', 'permissionOverrides'])
            ->get()
            ->map(fn ($u) => [
                'id' => $u->id,
                'name' => $u->name,
                'email' => $u->email,
                'roles' => $u->roles->pluck('name')->toArray(),
                'is_active' => (bool) $u->is_active,
                'last_login_at' => $u->last_login_at?->toIso8601String(),
                'is_admin' => $u->isSystemAdmin(),
                'areas' => $this->areaState($u),
            ]);

        return Inertia::render('Settings/Admin/Users/Index', [
            'users'          => $users,
            'availableRoles' => Role::orderBy('name')->pluck('name'),
            'authId'         => $request->user()->id,
            'can' => [
                'create' => true,
                'edit'   => true,
            ],
            'permissionAreas' => collect(AreaPermissions::areas())
                ->map(fn ($a, $key) => ['key' => $key, 'label' => $a['label'], 'group' => $a['group'], 'description' => $a['description']])
                ->values(),
            // Outcome of the last account action, shown by the page as an inline message.
            'result' => [
                'success' => $request->session()->get('success'),
                'error'   => $request->session()->get('error'),
            ],
        ]);
    }

    public function create(Request $request): Response
    {
        abort_unless($request->user()?->can('users.manage'), 403);

        $descriptions = [
            'System Admin'       => 'Full access, including user management, audit logs, market prices and backups.',
            'MES Officer'        => 'Records apprehension and turn-over intake and manages case details.',
            'Property Custodian' => 'Handles custody, storage and disposal of recorded assets.',
            'Accounting Officer' => 'Handles JEV entries and finance-related records.',
            'PENRO Management'   => 'Reviews assets, reports and compliance information.',
        ];

        return Inertia::render('Settings/Admin/Users/Create', [
            'roles' => Role::with('permissions')->orderBy('name')->get()->map(fn ($r) => [
                'name' => $r->name,
                'description' => $descriptions[$r->name] ?? null,
                'privileged' => $r->permissions->pluck('name')
                    ->intersect(AreaPermissions::ADMIN_ONLY)->isNotEmpty(),
            ])->values(),
        ]);
    }

    public function store(StoreUserRequest $request, AuditLogService $audit): RedirectResponse
    {
        $data = $request->validated();
        $actorId = $request->user()->id;

        $user = DB::transaction(function () use ($data, $audit, $actorId) {
            // Unknown random password: the person sets their own via the invitation link.
            $user = new User([
                'name' => $data['name'],
                'email' => $data['email'],
                'password' => Str::random(64),
                'is_active' => true,
            ]);
            // Not mass-assignable; admin-created accounts skip email verification (intentional:
            // the verified middleware would otherwise block them after setting a password).
            $user->forceFill(['email_verified_at' => now()])->save();

            $user->syncRoles([$data['role']]);

            $audit->log('user.created', $user, null, [
                'created_by' => $actorId,
                'email' => $user->email,
                'role' => $data['role'],
            ], $actorId);

            return $user;
        });

        // The transaction has committed; the account exists whatever happens next.
        if (! $this->sendInvitation($user)) {
            return redirect()->route('users.index')->with(
                'error',
                "Account created for {$user->name}, but the setup invitation could not be sent to {$user->email}. "
                .'The account exists but cannot be used until an invitation is sent. '
                .'Use "Resend setup invitation" in the user\'s Manage panel once mail is working.'
            );
        }

        return redirect()->route('users.index')->with(
            'success',
            "Account created for {$user->name}. A setup invitation was sent to {$user->email}. "
            .'If it doesn\'t arrive, use "Resend setup invitation" in the user\'s Manage panel.'
        );
    }

    public function resendInvitation(Request $request, User $user, AuditLogService $audit): RedirectResponse
    {
        abort_unless($request->user()?->can('users.manage'), 403);

        if (! $user->isActive()) {
            return back()->with('error', "{$user->name}'s account is deactivated. Reactivate it before sending an invitation.");
        }

        // "Pending" = has never signed in. Anyone else should use the password-reset action.
        if ($user->last_login_at !== null) {
            return back()->with('error', "{$user->name} has already signed in. Use \"Send password reset link\" instead.");
        }

        // Same throttle window Password::sendResetLink applies.
        if (Password::broker()->getRepository()->recentlyCreatedToken($user)) {
            return back()->with('error', "An invitation was sent to {$user->email} recently. Please wait a minute before sending another.");
        }

        if (! $this->sendInvitation($user)) {
            return back()->with('error', "The setup invitation could not be sent to {$user->email}. Please try again later.");
        }

        $actorId = $request->user()->id;
        $audit->log('user.invitation_resent', $user, null, ['resent_by' => $actorId, 'email' => $user->email], $actorId);

        return back()->with('success', "A new setup invitation was sent to {$user->email}. Earlier invitation links no longer work.");
    }

    /**
     * Issues a fresh broker token and mails it through the invitation notification.
     * Returns false on failure. Never logs the token or the link.
     */
    private function sendInvitation(User $user): bool
    {
        $broker = Password::broker();

        try {
            $token = $broker->createToken($user); // replaces any earlier token; expiry comes from config/auth.php
            $user->sendAccountSetupNotification($token);

            return true;
        } catch (Throwable $e) {
            Log::error('Account setup invitation could not be sent.', [
                'user_id' => $user->id,
                'exception' => $e::class,
                'message' => $e->getMessage(),
            ]);

            try {
                $broker->deleteToken($user); // don't leave a valid token nobody received
            } catch (Throwable) {
            }

            return false;
        }
    }

    public function update(UpdateUserRequest $request, User $user): RedirectResponse
    {
        abort_unless($request->user()?->can('users.manage'), 403);

        $user->update([
            'name' => $request->validated('name'),
            'email' => $request->validated('email'),
        ]);

        $user->syncRoles([$request->validated('role')]);

        return back()->with('success', "{$user->name}'s profile was updated.");
    }

    public function toggleActive(Request $request, User $user): RedirectResponse
    {
        abort_unless($request->user()?->can('users.manage'), 403);

        // Prevent self-deactivation
        if ($user->id === $request->user()->id) {
            return back()->with('error', 'You cannot deactivate your own account.');
        }

        $user->update(['is_active' => ! $user->is_active]);

        $status = $user->is_active ? 'reactivated' : 'deactivated';

        return back()->with('success', "{$user->name}'s account has been {$status}.");
    }

    public function sendPasswordReset(Request $request, User $user): RedirectResponse
    {
        abort_unless($request->user()?->can('users.manage'), 403);

        $status = Password::sendResetLink(['email' => $user->email]);

        if ($status === Password::RESET_LINK_SENT) {
            return back()->with('success', "Password reset link sent to {$user->email}.");
        }

        $message = $status === Password::RESET_THROTTLED
            ? "A reset link was sent to {$user->email} recently. Please wait a minute before sending another."
            : "Could not send a password reset link to {$user->email}.";

        return back()->with('error', $message);
    }

    private function areaState(User $u): array
{
    $overrides = $u->permissionOverrideMap();
    return collect(AreaPermissions::areas())->map(function ($a) use ($u, $overrides) {
        $roleDefault = $u->roleGrantsPermission($a['view']);
        $allowed = $u->isSystemAdmin() ? true : ($overrides[$a['view']] ?? $roleDefault);
        return [
            'allowed' => $allowed,
            'role_default' => $roleDefault,
            'source' => $allowed === $roleDefault ? 'role' : 'custom',
        ];
    })->all();
}

    public function updatePermissions(UpdateUserPermissionsRequest $request, User $user): RedirectResponse
    {
        $user->load('roles.permissions');
        abort_if($user->isSystemAdmin(), 403, 'System Admin access cannot be restricted.');

        $areas = $request->validated('areas');

        DB::transaction(function () use ($user, $areas) {
            foreach (AreaPermissions::areas() as $key => $area) {
                $allowed = (bool) $areas[$key];
                $perm = $area['view'];

                if ($allowed === $user->roleGrantsPermission($perm)) {
                    $user->permissionOverrides()->where('permission', $perm)->delete();
                } else {
                    $user->permissionOverrides()->updateOrCreate(
                        ['permission' => $perm],
                        ['allowed' => $allowed],
                    );
                }
            }
        });

        $user->forgetPermissionOverrides();

        return back()->with('success', "{$user->name}'s access was updated.");
    }
}