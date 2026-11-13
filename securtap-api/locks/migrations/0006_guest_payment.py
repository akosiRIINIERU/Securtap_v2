from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("locks", "0005_guest_retention_three_years"),
    ]

    operations = [
        migrations.AddField(
            model_name="guest", name="payment_method",
            field=models.TextField(blank=True, null=True),  # cash | gcash
        ),
        migrations.AddField(
            model_name="guest", name="payment_reference",
            field=models.TextField(blank=True, null=True),  # GCash reference / receipt number
        ),
        migrations.AddField(
            model_name="guest", name="payment_proof_url",
            field=models.TextField(blank=True, null=True),  # screenshot (Google Drive link)
        ),
        migrations.AddField(
            model_name="guest", name="payment_submitted_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
    ]
