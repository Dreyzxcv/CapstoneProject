<?php
// database/migrations/2026_12_11_000000_add_date_of_birth_to_incident_claimants_table.php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::table('incident_claimants', function (Blueprint $table) {
            $table->date('date_of_birth')->nullable()->after('address');
        });
    }

    public function down(): void
    {
        Schema::table('incident_claimants', function (Blueprint $table) {
            $table->dropColumn('date_of_birth');
        });
    }
};