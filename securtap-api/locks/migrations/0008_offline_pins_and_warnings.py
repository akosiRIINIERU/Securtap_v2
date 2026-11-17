from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("locks", "0007_entry_log_deleted_at"),
    ]

    operations = [
        migrations.AddField(
            model_name="lockpasscode",
            name="kind",
            # "online" (normal Tuya PIN) or "offline" (Tuya offline PIN, made while the
            # lock had no internet; it cannot be deleted early).
            field=models.TextField(default="online"),
        ),
        migrations.AddField(
            model_name="guest",
            name="offline_warning_sent_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
    ]
