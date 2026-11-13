from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("locks", "0006_guest_payment"),
    ]

    operations = [
        migrations.AddField(
            model_name="entrylog",
            name="deleted_at",
            # Hidden from the app at once; removed for good a day later (after the
            # sync's look-back window), so a deleted event is never re-added.
            field=models.DateTimeField(blank=True, null=True, db_index=True),
        ),
    ]
