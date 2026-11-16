-- OwnLine only: allow provider checkout state to evolve under ownlineRecharge.
-- Other source facts and every accepted recharge identity/conversion field remain immutable.
DO $ownline$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'ownline' THEN
    RETURN;
  END IF;

  EXECUTE $definition$
CREATE OR REPLACE FUNCTION guard_once_recharge() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE intent purchase_intents%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.order_number IS DISTINCT FROM OLD.order_number
      OR NEW.sales_storefront_id IS DISTINCT FROM OLD.sales_storefront_id OR NEW.purchase_intent_id IS DISTINCT FROM OLD.purchase_intent_id
      OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.fraction_digits IS DISTINCT FROM OLD.fraction_digits
      OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor OR NEW.points IS DISTINCT FROM OLD.points
      OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.request_payload IS DISTINCT FROM OLD.request_payload
      OR NEW.payment_method IS DISTINCT FROM OLD.payment_method OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
      OR NEW.conversion_snapshot IS DISTINCT FROM OLD.conversion_snapshot OR NEW.import_batch_id IS DISTINCT FROM OLD.import_batch_id
      OR (NEW.source_payload IS DISTINCT FROM OLD.source_payload
        AND (OLD.sales_storefront_id IS DISTINCT FROM 'ownline'
          OR (NEW.source_payload - 'ownlineRecharge') IS DISTINCT FROM (OLD.source_payload - 'ownlineRecharge')))
      OR (OLD.mock_scenario IS NOT NULL AND NEW.mock_scenario IS DISTINCT FROM OLD.mock_scenario)
      OR (OLD.mock_payment_status IS NOT NULL AND NEW.mock_payment_status IS DISTINCT FROM OLD.mock_payment_status)
      OR (OLD.mock_observed_at IS NOT NULL AND NEW.mock_observed_at IS DISTINCT FROM OLD.mock_observed_at)
      OR (OLD.mock_provider_transaction_id IS NOT NULL AND NEW.mock_provider_transaction_id IS DISTINCT FROM OLD.mock_provider_transaction_id)
      OR (OLD.provider_transaction_id IS NOT NULL AND NEW.provider_transaction_id IS DISTINCT FROM OLD.provider_transaction_id)
      OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at)
      OR (OLD.points_ledger_id IS NOT NULL AND NEW.points_ledger_id IS DISTINCT FROM OLD.points_ledger_id) THEN
      RAISE EXCEPTION 'Accepted recharge identity and conversion are immutable'; END IF;
  END IF;
  IF NEW.purchase_intent_id IS NOT NULL THEN
    SELECT * INTO intent FROM purchase_intents WHERE id=NEW.purchase_intent_id;
    IF intent.user_id IS DISTINCT FROM NEW.user_id OR intent.storefront_id IS DISTINCT FROM NEW.sales_storefront_id THEN
      RAISE EXCEPTION 'Recharge purchase intent owner/storefront mismatch'; END IF;
  END IF;
  RETURN NEW;
END $function$;
  $definition$;
END
$ownline$;
