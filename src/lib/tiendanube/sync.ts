import type { SupabaseClient } from '@supabase/supabase-js';
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe';
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write';
import {
  customerOf,
  orderRef,
  productsSummary,
  shouldMoveStage,
  targetStageFor,
  trackingOf,
  type OnlineStageKey,
  type TnOrder,
} from './mapping';

export interface SyncContext {
  accountId: string;
  /** user_id de auditoría para los INSERT (quien instaló la integración). */
  userId: string;
}

export type SyncOutcome =
  | { status: 'ok'; detail: string; dealId: string }
  | { status: 'skipped'; detail: string };

/**
 * Lleva un pedido de Tienda Nube al CRM. Idempotente: se puede llamar
 * N veces con el mismo pedido (webhooks duplicados o desordenados,
 * resincronización manual) y converge al mismo resultado.
 *
 *   1. Contacto: busca por teléfono (misma regla que el webhook de
 *      WhatsApp); si no existe lo crea. Etiqueta "Origen: Tienda Nube" y,
 *      una vez pagado, "Cliente".
 *   2. Deal en el embudo Online, identificado por order_ref = "TN-<número>".
 *      Lo crea o lo actualiza, y lo mueve de etapa solo hacia adelante
 *      (o a "Perdido" si se cancela). Mover la etapa dispara las
 *      automatizaciones "Deal entra en una etapa" (migración 044).
 */
export async function syncOrder(
  db: SupabaseClient,
  ctx: SyncContext,
  order: TnOrder,
): Promise<SyncOutcome> {
  const target = targetStageFor(order);
  const ref = orderRef(order);

  const { data: pipeline } = await db
    .from('pipelines')
    .select('id')
    .eq('account_id', ctx.accountId)
    .eq('business_line', 'online')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!pipeline) return { status: 'skipped', detail: 'no hay pipeline Online' };

  const { data: stages } = await db
    .from('pipeline_stages')
    .select('id, stage_key')
    .eq('pipeline_id', pipeline.id);
  const stageByKey = new Map<string, string>();
  const keyByStage = new Map<string, string>();
  for (const s of (stages ?? []) as { id: string; stage_key: string | null }[]) {
    if (!s.stage_key) continue;
    stageByKey.set(s.stage_key, s.id);
    keyByStage.set(s.id, s.stage_key);
  }
  const targetStageId = stageByKey.get(target);
  if (!targetStageId) return { status: 'skipped', detail: `falta la etapa ${target}` };

  const contactId = await upsertContact(db, ctx, order);
  const paid = target !== 'online_payment_pending' && target !== 'online_lost';
  if (contactId) {
    await tagContact(db, ctx.accountId, contactId, 'Origen: Tienda Nube');
    if (paid) await tagContact(db, ctx.accountId, contactId, 'Cliente');
  }

  const customer = customerOf(order);
  const tracking = trackingOf(order);
  const fields = {
    value: Number(order.total ?? 0) || 0,
    currency: order.currency || 'ARS',
    tracking_code: tracking.code,
    shipping_carrier: tracking.carrier,
    city: order.shipping_address?.city?.trim() || null,
    province: order.shipping_address?.province?.trim() || null,
  };

  const { data: existing } = await db
    .from('deals')
    .select('id, stage_id, contact_id, tracking_code, shipping_carrier, city, province')
    .eq('account_id', ctx.accountId)
    .eq('order_ref', ref)
    .maybeSingle();

  if (existing) {
    return updateDeal(db, existing, fields, keyByStage, target, targetStageId, contactId);
  }

  // Un pedido que llega ya cancelado no merece una tarjeta nueva.
  if (target === 'online_lost') return { status: 'skipped', detail: `${ref} cancelado sin deal previo` };

  const { data: created, error } = await db
    .from('deals')
    .insert({
      account_id: ctx.accountId,
      user_id: ctx.userId,
      pipeline_id: pipeline.id,
      stage_id: targetStageId,
      contact_id: contactId,
      title: `Pedido #${order.number}${customer.name ? ` — ${customer.name}` : ''}`.slice(0, 200),
      order_ref: ref,
      segment: 'Comprador online',
      lead_source: 'Tienda Nube',
      notes: productsSummary(order) || null,
      status: 'open',
      ...fields,
    })
    .select('id')
    .single();

  if (error) {
    // Otro webhook del mismo pedido ganó la carrera: actualizar ese deal.
    if (isUniqueViolation(error)) {
      const { data: raced } = await db
        .from('deals')
        .select('id, stage_id, contact_id, tracking_code, shipping_carrier, city, province')
        .eq('account_id', ctx.accountId)
        .eq('order_ref', ref)
        .maybeSingle();
      if (raced) return updateDeal(db, raced, fields, keyByStage, target, targetStageId, contactId);
    }
    throw new Error(`no se pudo crear el deal ${ref}: ${error.message}`);
  }
  return { status: 'ok', detail: `${ref} creado en ${target}`, dealId: created.id };
}

async function updateDeal(
  db: SupabaseClient,
  existing: {
    id: string;
    stage_id: string;
    contact_id: string | null;
    tracking_code: string | null;
    shipping_carrier: string | null;
    city: string | null;
    province: string | null;
  },
  fields: {
    value: number;
    currency: string;
    tracking_code: string | null;
    shipping_carrier: string | null;
    city: string | null;
    province: string | null;
  },
  keyByStage: Map<string, string>,
  target: OnlineStageKey,
  targetStageId: string,
  contactId: string | null,
): Promise<SyncOutcome> {
  // Lo que cargó una persona a mano no se pisa con vacíos.
  const patch: Record<string, unknown> = {
    value: fields.value,
    currency: fields.currency,
    tracking_code: fields.tracking_code ?? existing.tracking_code,
    shipping_carrier: fields.shipping_carrier ?? existing.shipping_carrier,
    city: existing.city ?? fields.city,
    province: existing.province ?? fields.province,
  };
  if (!existing.contact_id && contactId) patch.contact_id = contactId;

  const move = shouldMoveStage(keyByStage.get(existing.stage_id), target);
  if (move) {
    patch.stage_id = targetStageId;
    if (target === 'online_lost') patch.lost_reason = 'Pago no concretado';
  }

  const { error } = await db.from('deals').update(patch).eq('id', existing.id);
  if (error) throw new Error(`no se pudo actualizar el deal: ${error.message}`);
  return {
    status: 'ok',
    detail: move ? `movido a ${target}` : 'datos actualizados',
    dealId: existing.id,
  };
}

async function upsertContact(
  db: SupabaseClient,
  ctx: SyncContext,
  order: TnOrder,
): Promise<string | null> {
  const customer = customerOf(order);
  if (!customer.phone) return null;

  const existing = await findExistingContact(db, ctx.accountId, customer.phone);
  if (existing) {
    const patch: Record<string, unknown> = {};
    if (!existing.email && customer.email) patch.email = customer.email;
    if (!existing.name && customer.name) patch.name = customer.name;
    if (Object.keys(patch).length > 0) {
      await db.from('contacts').update(patch).eq('id', existing.id).eq('account_id', ctx.accountId);
    }
    await fillLocation(db, ctx.accountId, existing.id, order);
    return existing.id;
  }

  const { data: created, error } = await db
    .from('contacts')
    .insert({
      account_id: ctx.accountId,
      user_id: ctx.userId,
      phone: customer.phone,
      name: customer.name || customer.phone,
      email: customer.email,
    })
    .select('id')
    .single();
  if (error) {
    if (isUniqueViolation(error)) {
      const raced = await findExistingContact(db, ctx.accountId, customer.phone);
      if (raced) return raced.id;
    }
    console.error('[tiendanube] contact insert failed:', error.message);
    return null;
  }
  await fillLocation(db, ctx.accountId, created.id, order);
  return created.id;
}

/** Completa los campos personalizados Ciudad / Provincia si están vacíos. */
async function fillLocation(db: SupabaseClient, accountId: string, contactId: string, order: TnOrder) {
  const values: Record<string, string | null | undefined> = {
    Ciudad: order.shipping_address?.locality?.trim() || order.shipping_address?.city?.trim(),
    Provincia: order.shipping_address?.province?.trim(),
  };
  const { data: fields } = await db
    .from('custom_fields')
    .select('id, field_name')
    .eq('account_id', accountId)
    .in('field_name', Object.keys(values));
  for (const f of (fields ?? []) as { id: string; field_name: string }[]) {
    const value = values[f.field_name];
    if (!value) continue;
    // ignoreDuplicates: un valor que ya existe (cargado a mano) se respeta.
    await db
      .from('contact_custom_values')
      .upsert(
        { contact_id: contactId, custom_field_id: f.id, value },
        { onConflict: 'contact_id,custom_field_id', ignoreDuplicates: true },
      );
  }
}

async function tagContact(db: SupabaseClient, accountId: string, contactId: string, tagName: string) {
  const { data: tag } = await db
    .from('tags')
    .select('id')
    .eq('account_id', accountId)
    .eq('name', tagName)
    .maybeSingle();
  if (!tag) return;
  try {
    await addContactTagIfAbsent(db, { accountId, contactId, tagId: tag.id });
  } catch (err) {
    console.error('[tiendanube] tag failed:', tagName, err);
  }
}
