"""Removes the payment feature: the GCash receipt table and the guest payment columns."""

from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ('locks', '0011_activity_actor'),
    ]

    operations = [
        migrations.DeleteModel(name='PaymentReceipt'),
        migrations.RemoveField(model_name='guest', name='payment_status'),
        migrations.RemoveField(model_name='guest', name='payment_method'),
        migrations.RemoveField(model_name='guest', name='payment_reference'),
        migrations.RemoveField(model_name='guest', name='payment_proof_url'),
        migrations.RemoveField(model_name='guest', name='payment_submitted_at'),
        migrations.RemoveField(model_name='guest', name='payment_receipt_type'),
    ]
