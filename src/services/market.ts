import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import type { ProductType } from '../contract.js';
import type { Db } from '../db/client.js';
import {
  harvestInvestments,
  harvests,
  investments,
  ledgerEntries,
  listings,
  orders,
  packages,
  type HarvestRow,
  type ListingRow,
  type OrderRow,
  type UserRow,
} from '../db/schema.js';
import { conflict, forbidden, invalidState, notFound } from '../lib/errors.js';
import { splitSale } from '../lib/money.js';
import { claimUploads, notify, rupiah } from './common.js';

export async function createHarvest(
  db: Db,
  farmer: UserRow,
  input: { packageId: string; productType: ProductType; quantity: number; unit: string; harvestedAt: Date; notes: string },
): Promise<HarvestRow> {
  return db.transaction(async (tx) => {
    const [pkg] = await tx.select().from(packages).where(eq(packages.id, input.packageId)).limit(1);
    if (!pkg) throw notFound('Paket tanam');
    if (pkg.farmerId !== farmer.id) throw forbidden('Paket ini tidak Anda kerjakan.');
    const participants = await tx
      .select()
      .from(investments)
      .where(and(eq(investments.packageId, pkg.id), inArray(investments.status, ['GROWING', 'HARVESTED'])))
      .for('update');
    if (!participants.length) {
      throw invalidState('Belum ada pohon yang tumbuh pada paket ini, jadi panen belum bisa dicatat.');
    }
    const [harvest] = await tx
      .insert(harvests)
      .values({ ...input, farmerId: farmer.id })
      .returning();
    await tx
      .insert(harvestInvestments)
      .values(participants.map((p) => ({ harvestId: harvest!.id, investmentId: p.id })));
    await tx
      .update(investments)
      .set({ status: 'HARVESTED' })
      .where(and(eq(investments.packageId, pkg.id), eq(investments.status, 'GROWING')));
    for (const p of participants) {
      await notify(
        tx,
        p.investorId,
        'market',
        'Pohon Anda dipanen',
        `Panen ${input.quantity} ${input.unit} dari ${pkg.title} sudah dicatat dan akan dijual di Pasar.`,
        `/investments/${p.id}`,
      );
    }
    return harvest!;
  });
}

export async function createListing(
  db: Db,
  user: UserRow,
  input: { harvestId: string; title: string; pricePerUnit: number; shippingNote: string; photoId?: string | undefined },
): Promise<ListingRow> {
  return db.transaction(async (tx) => {
    const [harvest] = await tx.select().from(harvests).where(eq(harvests.id, input.harvestId)).limit(1);
    if (!harvest) throw notFound('Panen');
    if (user.role !== 'ADMIN' && harvest.farmerId !== user.id) throw forbidden('Panen ini bukan milik Anda.');
    if (input.photoId) await claimUploads(tx, user, [input.photoId], 'PUBLIC');
    const [row] = await tx
      .insert(listings)
      .values({
        harvestId: harvest.id,
        sellerId: harvest.farmerId,
        title: input.title,
        quantity: harvest.quantity,
        availableQuantity: harvest.quantity,
        pricePerUnit: input.pricePerUnit,
        shippingNote: input.shippingNote,
        photoUploadId: input.photoId ?? null,
      })
      .onConflictDoNothing({ target: listings.harvestId })
      .returning();
    if (!row) throw conflict('Panen ini sudah dijual di Pasar.');
    return row;
  });
}

/** Membuat pesanan dan mengurangi stok secara atomik (tidak bisa terjual berlebih). */
export async function createOrder(
  db: Db,
  buyer: UserRow,
  input: { listingId: string; quantity: number; shippingAddress: string },
): Promise<OrderRow> {
  return db.transaction(async (tx) => {
    const [taken] = await tx
      .update(listings)
      .set({
        availableQuantity: sql`${listings.availableQuantity} - ${input.quantity}`,
        status: sql`CASE WHEN ${listings.availableQuantity} - ${input.quantity} = 0 THEN 'SOLD' ELSE ${listings.status} END`,
      })
      .where(
        and(eq(listings.id, input.listingId), eq(listings.status, 'OPEN'), gte(listings.availableQuantity, input.quantity)),
      )
      .returning();
    if (!taken) {
      const [l] = await tx.select().from(listings).where(eq(listings.id, input.listingId)).limit(1);
      if (!l) throw notFound('Hasil panen');
      if (l.status !== 'OPEN') throw invalidState('Hasil panen ini sudah habis atau ditutup.');
      throw conflict(`Stok tersisa hanya ${l.availableQuantity}. Kurangi jumlah pesanan lalu coba lagi.`);
    }
    const total = input.quantity * taken.pricePerUnit;
    const [order] = await tx
      .insert(orders)
      .values({
        listingId: taken.id,
        buyerId: buyer.id,
        sellerId: taken.sellerId,
        quantity: input.quantity,
        total,
        shippingAddress: input.shippingAddress,
      })
      .returning();
    await notify(
      tx,
      taken.sellerId,
      'market',
      'Pesanan baru',
      `${buyer.name} memesan ${input.quantity} dari "${taken.title}" senilai ${rupiah(total)}.`,
      `/orders/${order!.id}`,
    );
    return order!;
  });
}

async function getOrder(db: Db, id: string): Promise<OrderRow> {
  const [o] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
  if (!o) throw notFound('Pesanan');
  return o;
}

const isSeller = (user: UserRow, o: OrderRow) => user.role === 'ADMIN' || o.sellerId === user.id;

async function sellerStep(
  db: Db,
  user: UserRow,
  orderId: string,
  from: 'PENDING' | 'CONFIRMED',
  to: 'CONFIRMED' | 'SHIPPED',
): Promise<OrderRow> {
  return db.transaction(async (tx) => {
    const o = await getOrder(tx, orderId);
    if (!isSeller(user, o)) throw forbidden('Hanya penjual yang bisa melakukan ini.');
    const [row] = await tx
      .update(orders)
      .set({ status: to })
      .where(and(eq(orders.id, o.id), eq(orders.status, from)))
      .returning();
    if (!row) {
      throw invalidState(
        to === 'CONFIRMED'
          ? 'Pesanan hanya bisa dikonfirmasi saat masih menunggu.'
          : 'Pesanan harus dikonfirmasi dulu sebelum dikirim.',
      );
    }
    await notify(
      tx,
      o.buyerId,
      'market',
      to === 'CONFIRMED' ? 'Pesanan dikonfirmasi' : 'Pesanan dikirim',
      to === 'CONFIRMED'
        ? 'Penjual sudah menerima pesanan Anda dan sedang menyiapkannya.'
        : 'Pesanan Anda sedang dikirim. Tekan "Pesanan diterima" setelah barang sampai.',
      `/orders/${o.id}`,
    );
    return row;
  });
}

export const confirmOrder = (db: Db, user: UserRow, id: string) => sellerStep(db, user, id, 'PENDING', 'CONFIRMED');
export const shipOrder = (db: Db, user: UserRow, id: string) => sellerStep(db, user, id, 'CONFIRMED', 'SHIPPED');

export async function cancelOrder(db: Db, user: UserRow, orderId: string): Promise<OrderRow> {
  return db.transaction(async (tx) => {
    const o = await getOrder(tx, orderId);
    if (o.buyerId !== user.id && !isSeller(user, o)) throw forbidden();
    const [row] = await tx
      .update(orders)
      .set({ status: 'CANCELLED' })
      .where(and(eq(orders.id, o.id), inArray(orders.status, ['PENDING', 'CONFIRMED'])))
      .returning();
    if (!row) throw invalidState('Pesanan yang sudah dikirim, selesai, atau batal tidak bisa dibatalkan.');
    // Stok kembali.
    await tx
      .update(listings)
      .set({
        availableQuantity: sql`${listings.availableQuantity} + ${o.quantity}`,
        status: sql`CASE WHEN ${listings.status} = 'SOLD' THEN 'OPEN' ELSE ${listings.status} END`,
      })
      .where(eq(listings.id, o.listingId));
    const other = user.id === o.buyerId ? o.sellerId : o.buyerId;
    await notify(tx, other, 'market', 'Pesanan dibatalkan', 'Pesanan dibatalkan dan stok sudah dikembalikan.', `/orders/${o.id}`);
    return row;
  });
}

/**
 * Pembeli menyatakan pesanan selesai. Memicu bagi hasil tepat satu kali: perubahan status bersyarat
 * (SHIPPED -> COMPLETED) hanya bisa menang sekali, dan tiap baris buku dana punya kunci unik per pesanan.
 * Panggilan ulang mengembalikan pesanan yang sama tanpa efek.
 */
export async function completeOrder(db: Db, buyer: UserRow, orderId: string): Promise<OrderRow> {
  return db.transaction(async (tx) => {
    const o = await getOrder(tx, orderId);
    if (o.buyerId !== buyer.id) throw forbidden('Hanya pembeli yang bisa menyelesaikan pesanan.');
    const [done] = await tx
      .update(orders)
      .set({ status: 'COMPLETED', completedAt: new Date() })
      .where(and(eq(orders.id, o.id), eq(orders.status, 'SHIPPED')))
      .returning();
    if (!done) {
      const current = await getOrder(tx, o.id);
      if (current.status === 'COMPLETED') return current;
      throw invalidState('Pesanan baru bisa diselesaikan setelah dikirim penjual.');
    }

    const [listing] = await tx.select().from(listings).where(eq(listings.id, o.listingId)).limit(1);
    const participants = await tx
      .select({
        investmentId: investments.id,
        investorId: investments.investorId,
        code: investments.code,
        treeCount: investments.treeCount,
        shareInvestorPct: investments.shareInvestorPct,
        shareFarmerPct: investments.shareFarmerPct,
      })
      .from(harvestInvestments)
      .innerJoin(investments, eq(investments.id, harvestInvestments.investmentId))
      .where(eq(harvestInvestments.harvestId, listing!.harvestId));

    const split = splitSale(o.total, participants);
    const label = `penjualan "${listing!.title}"`;
    const entries: (typeof ledgerEntries.$inferInsert)[] = [
      {
        type: 'SALE_COMMISSION',
        amount: split.commission,
        orderId: o.id,
        note: `Komisi 5% dari ${label}`,
        idempotencyKey: `sale:${o.id}:commission`,
      },
      ...split.investors.map((i) => ({
        type: 'PAYOUT_INVESTOR' as const,
        amount: i.amount,
        orderId: o.id,
        investmentId: i.investmentId,
        userId: i.investorId,
        note: `Bagi hasil penanam dari ${label}`,
        idempotencyKey: `sale:${o.id}:investor:${i.investmentId}`,
      })),
      {
        type: 'PAYOUT_FARMER',
        amount: split.farmer,
        orderId: o.id,
        userId: o.sellerId,
        note: `Bagi hasil Cultivator Online dari ${label}`,
        idempotencyKey: `sale:${o.id}:farmer`,
      },
      {
        type: 'PAYOUT_PLATFORM',
        amount: split.platform,
        orderId: o.id,
        note: `Bagian NANDUR dari ${label} (termasuk sisa pembulatan)`,
        idempotencyKey: `sale:${o.id}:platform`,
      },
    ];
    await tx.insert(ledgerEntries).values(entries);

    for (const i of split.investors) {
      await notify(
        tx,
        i.investorId,
        'funds',
        'Bagi hasil diterima',
        `Anda menerima ${rupiah(i.amount)} dari ${label}.`,
        `/investments/${i.investmentId}`,
      );
    }
    await notify(tx, o.sellerId, 'funds', 'Pesanan selesai', `Bagian Anda ${rupiah(split.farmer)} dari ${label}.`, `/orders/${o.id}`);

    // Investasi selesai bila seluruh stok semua panennya sudah terjual dan semua pesanannya selesai.
    for (const p of participants) {
      const linked = await tx
        .select({ harvestId: harvestInvestments.harvestId, listingId: listings.id, available: listings.availableQuantity })
        .from(harvestInvestments)
        .leftJoin(listings, eq(listings.harvestId, harvestInvestments.harvestId))
        .where(eq(harvestInvestments.investmentId, p.investmentId));
      if (linked.some((l) => l.listingId === null || l.available !== 0)) continue;
      const listingIds = linked.map((l) => l.listingId!);
      const [open] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(inArray(orders.listingId, listingIds), inArray(orders.status, ['PENDING', 'CONFIRMED', 'SHIPPED'])))
        .limit(1);
      if (open) continue;
      const [completed] = await tx
        .update(investments)
        .set({ status: 'COMPLETED' })
        .where(and(eq(investments.id, p.investmentId), eq(investments.status, 'HARVESTED')))
        .returning({ id: investments.id });
      if (completed) {
        await notify(
          tx,
          p.investorId,
          'funds',
          'Investasi selesai',
          `Seluruh hasil panen ${p.code} sudah terjual dan dibagi.`,
          `/investments/${p.investmentId}`,
        );
      }
    }
    return done;
  });
}

