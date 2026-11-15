import uuid

import django.utils.timezone
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("locks", "0008_offline_pins_and_warnings"),
    ]

    operations = [
        migrations.AddField(
            model_name="guest",
            name="payment_receipt_type",
            field=models.TextField(blank=True, null=True),
        ),
        migrations.CreateModel(
            name="PaymentReceipt",
            fields=[
                ("id", models.UUIDField(default=uuid.uuid4, primary_key=True, serialize=False)),
                ("guest_id", models.UUIDField(unique=True)),
                ("content_type", models.TextField()),
                ("file_name", models.TextField(blank=True, null=True)),
                ("size", models.IntegerField()),
                ("data", models.BinaryField()),
                ("created_at", models.DateTimeField(default=django.utils.timezone.now)),
            ],
            options={"db_table": "payment_receipts"},
        ),
    ]
