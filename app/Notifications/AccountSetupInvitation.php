<?php

namespace App\Notifications;

use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

class AccountSetupInvitation extends Notification
{
    public function __construct(public string $token) {}

    public function via(object $notifiable): array
    {
        return ['mail'];
    }

    public function toMail(object $notifiable): MailMessage
    {
        // Same URL shape as Laravel's reset link, so it opens the existing password.reset form.
        $url = url(route('password.reset', [
            'token' => $this->token,
            'email' => $notifiable->getEmailForPasswordReset(),
        ], false));

        // Same config source as ResetPasswordNotification; nothing hardcoded.
        $expire = (int) config('auth.passwords.'.config('auth.defaults.passwords').'.expire');

        return (new MailMessage)
            ->subject('You’re invited to set up your ForestTrack account')
            ->view(
                ['mail.account-setup-invitation', 'mail.account-setup-invitation-text'],
                ['url' => $url, 'expire' => $expire, 'name' => $notifiable->name],
            );
    }
}