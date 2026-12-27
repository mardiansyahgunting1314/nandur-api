// Mengubah baris basis data menjadi objek kontrak. Semua pemuatan relasi dilakukan per kelompok (tanpa N+1).
import { inArray } from 'drizzle-orm';
import type { Db } from './db/client.js';
import {
  harvests,
  investments,
  lands,
  listings,
  packages,
  species,
  users,
  type CareItemRow,
  type DemandRow,
  type HarvestRow,
  type InvestmentRow,
  type LandRow,
  type LedgerRow,
  type ListingRow,
  type NotificationRow,
  type OrderRow,
  type PackageRow,
  type ReportRow,
  type SpeciesRow,
  type TaskRow,
  type TreeRow,
  type UserRow,
} from './db/schema.js';

const uniq = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((x): x is string => !!x))];
const toMap = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));
const iso = (d: Date) => d.toISOString();
const isoOrNull = (d: Date | null) => (d ? d.toISOString() : null);

function must<T>(v: T | undefined, what: string): T {
  if (v === undefined) throw new Error(`Relasi hilang: ${what}`);
  return v;
}

export const uploadUrl = (baseUrl: string, id: string) => `${baseUrl}/v1/uploads/${id}`;

async function usersById(db: Db, ids: string[]) {
  return ids.length ? toMap(await db.select().from(users).where(inArray(users.id, ids))) : new Map<string, UserRow>();
}

export function userDto(u: UserRow, demoMode: boolean, baseUrl: string) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    role: u.role,
    verificationStatus: u.verificationStatus,
    createdAt: iso(u.createdAt),
    avatarUrl: u.avatarUploadId ? uploadUrl(baseUrl, u.avatarUploadId) : null,
    address: u.address,
    isDemo: u.isDemo,
    ...(demoMode && u.isDemo ? { demo: true as const } : {}),
  };
}

export function speciesDto(s: SpeciesRow, baseUrl: string) {
  return {
    id: s.id,
    slug: s.slug,
    name: s.name,
    latinName: s.latinName,
    category: s.category,
    description: s.description,
    elevationMin: s.elevationMin,
    elevationMax: s.elevationMax,
    elevationZones: s.elevationZones,
    soil: s.soil,
    phMin: s.phMin,
    phMax: s.phMax,
    harvestYearsMin: s.harvestYearsMin,
    harvestYearsMax: s.harvestYearsMax,
    productTypes: s.productTypes,
    yieldPerTree: s.yieldPerTree,
    marketNote: s.marketNote,
    risks: s.risks,
    spacingOptions: s.spacingOptions,
    imageUrl: s.imageUploadId ? uploadUrl(baseUrl, s.imageUploadId) : null,
  };
}

export function careItemDto(c: CareItemRow) {
  return {
    id: c.id,
    category: c.category,
    name: c.name,
    purpose: c.purpose,
    benefit: c.benefit,
    dosage: c.dosage,
    method: c.method,
    timing: c.timing,
    priceNote: c.priceNote,
    speciesSlugs: c.speciesSlugs,
  };
}

/** `withDocuments` hanya true untuk pemilik lahan dan admin. */
export function landDto(l: LandRow, ownerName: string, withDocuments: boolean) {
  return {
    id: l.id,
    ownerId: l.ownerId,
    ownerName,
    name: l.name,
    purpose: l.purpose,
    status: l.status,
    province: l.province,
    regency: l.regency,
    district: l.district,
    address: l.address,
    areaHa: l.areaHa,
    elevationM: l.elevationM,
    zone: l.zone,
    soilType: l.soilType,
    soilPh: l.soilPh,
    lat: l.lat,
    lng: l.lng,
    access: l.access,
    infrastructure: l.infrastructure,
    existingTrees: l.existingTrees,
    photoIds: l.photoIds,
    ...(withDocuments ? { documents: l.documents } : {}),
    rejectionReason: withDocuments ? l.rejectionReason : null,
    createdAt: iso(l.createdAt),
  };
}

export async function loadLands(db: Db, rows: LandRow[], withDocuments: boolean) {
  const owners = await usersById(db, uniq(rows.map((r) => r.ownerId)));
  return rows.map((l) => landDto(l, must(owners.get(l.ownerId), 'pemilik lahan').name, withDocuments));
}

export async function loadPackages(db: Db, rows: PackageRow[], baseUrl: string) {
  if (!rows.length) return [];
  const [sp, ld] = await Promise.all([
    db.select().from(species).where(inArray(species.id, uniq(rows.map((r) => r.speciesId)))),
    db.select().from(lands).where(inArray(lands.id, uniq(rows.map((r) => r.landId)))),
  ]);
  const spMap = toMap(sp);
  const landMap = toMap(ld);
  const people = await usersById(db, uniq([...rows.map((r) => r.farmerId), ...ld.map((l) => l.ownerId)]));
  return rows.map((p) => {
    const land = must(landMap.get(p.landId), 'lahan paket');
    return {
      id: p.id,
      title: p.title,
      status: p.status,
      species: speciesDto(must(spMap.get(p.speciesId), 'jenis pohon'), baseUrl),
      land: landDto(land, must(people.get(land.ownerId), 'pemilik lahan').name, false),
      farmer: { id: p.farmerId, name: must(people.get(p.farmerId), 'petani').name },
      pricePerTree: p.pricePerTree,
      totalSlots: p.totalSlots,
      availableSlots: p.availableSlots,
      minTrees: p.minTrees,
      durationMonths: p.durationMonths,
      spacingOptions: p.spacingOptions,
      shareInvestorPct: p.shareInvestorPct,
      shareFarmerPct: p.shareFarmerPct,
      sharePlatformPct: p.sharePlatformPct,
      projectionLowPerTree: p.projectionLowPerTree,
      projectionHighPerTree: p.projectionHighPerTree,
      description: p.description,
      reservedForUserId: p.reservedForUserId,
    };
  });
}

/** Kemajuan 0-100 untuk cincin "Lingkar Tahun": Dana, Tanam, Tumbuh, Panen, Hasil. */
export function progressPct(inv: InvestmentRow, durationMonths: number, now = new Date()): number {
  switch (inv.status) {
    case 'PENDING_PAYMENT':
    case 'CANCELLED':
      return 0;
    case 'FUNDED':
      return 20;
    case 'PLANTING':
      return 30;
    case 'GROWING': {
      if (!inv.plantedAt || durationMonths <= 0) return 40;
      const months = (now.getTime() - inv.plantedAt.getTime()) / (30.44 * 24 * 3600 * 1000);
      const ratio = Math.max(0, Math.min(1, months / durationMonths));
      return 40 + Math.round(ratio * 40);
    }
    case 'HARVESTED':
      return 90;
    case 'COMPLETED':
      return 100;
  }
}

export async function loadInvestments(db: Db, rows: InvestmentRow[], baseUrl: string) {
  if (!rows.length) return [];
  const pkgRows = await db
    .select()
    .from(packages)
    .where(inArray(packages.id, uniq(rows.map((r) => r.packageId))));
  const pkgDtos = await loadPackages(db, pkgRows, baseUrl);
  const pkgMap = new Map(pkgDtos.map((p) => [p.id, p]));
  return rows.map((i) => {
    const pkg = must(pkgMap.get(i.packageId), 'paket investasi');
    return {
      id: i.id,
      code: i.code,
      package: pkg,
      treeCount: i.treeCount,
      spacing: i.spacing,
      fertilizerPlan: i.fertilizerPlan,
      carePlan: i.carePlan,
      harvestMethod: i.harvestMethod,
      unitPrice: i.unitPrice,
      subtotal: i.subtotal,
      managementFee: i.managementFee,
      total: i.total,
      status: i.status,
      shareInvestorPct: i.shareInvestorPct,
      shareFarmerPct: i.shareFarmerPct,
      sharePlatformPct: i.sharePlatformPct,
      escrowBalance: i.escrowBalance,
      agreedAt: iso(i.agreedAt),
      paidAt: isoOrNull(i.paidAt),
      plantedAt: isoOrNull(i.plantedAt),
      progressPct: progressPct(i, pkg.durationMonths),
      createdAt: iso(i.createdAt),
    };
  });
}

export function treeDto(t: TreeRow, speciesName: string, baseUrl: string) {
  return {
    id: t.id,
    code: t.code,
    investmentId: t.investmentId,
    speciesName,
    status: t.status,
    lat: t.lat,
    lng: t.lng,
    plantedAt: isoOrNull(t.plantedAt),
    latestHeightCm: t.latestHeightCm,
    latestDiameterCm: t.latestDiameterCm,
    latestPhotoUrl: t.latestPhotoUploadId ? uploadUrl(baseUrl, t.latestPhotoUploadId) : null,
  };
}

export async function loadReports(db: Db, rows: ReportRow[], baseUrl: string) {
  const farmers = await usersById(db, uniq(rows.map((r) => r.farmerId)));
  return rows.map((r) => ({
    id: r.id,
    clientId: r.clientId,
    investmentId: r.investmentId,
    treeId: r.treeId,
    farmer: { id: r.farmerId, name: must(farmers.get(r.farmerId), 'petani laporan').name },
    activity: r.activity,
    occurredAt: iso(r.occurredAt),
    notes: r.notes,
    heightCm: r.heightCm,
    diameterCm: r.diameterCm,
    condition: r.condition,
    leafCondition: r.leafCondition,
    stemCondition: r.stemCondition,
    hasFlower: r.hasFlower,
    hasFruit: r.hasFruit,
    inputName: r.inputName,
    inputDose: r.inputDose,
    lat: r.lat,
    lng: r.lng,
    photos: r.photoIds.map((id) => ({ id, url: uploadUrl(baseUrl, id) })),
    status: r.status,
    reviewNote: r.reviewNote,
    recommendation: r.recommendation,
    createdAt: iso(r.createdAt),
  }));
}

export async function loadTasks(db: Db, rows: TaskRow[]) {
  const ids = uniq(rows.map((r) => r.investmentId));
  const invs = ids.length
    ? await db.select({ id: investments.id, code: investments.code }).from(investments).where(inArray(investments.id, ids))
    : [];
  const codes = new Map(invs.map((i) => [i.id, i.code]));
  return rows.map((t) => ({
    id: t.id,
    investmentId: t.investmentId,
    investmentCode: must(codes.get(t.investmentId), 'investasi tugas'),
    title: t.title,
    activity: t.activity,
    instructions: t.instructions,
    dueDate: iso(t.dueDate),
    status: t.status,
    farmerId: t.farmerId,
  }));
}

export async function loadHarvests(db: Db, rows: HarvestRow[]) {
  if (!rows.length) return [];
  const [pk, ls] = await Promise.all([
    db
      .select({ id: packages.id, title: packages.title })
      .from(packages)
      .where(inArray(packages.id, uniq(rows.map((r) => r.packageId)))),
    db
      .select({ id: listings.id, harvestId: listings.harvestId })
      .from(listings)
      .where(
        inArray(
          listings.harvestId,
          rows.map((r) => r.id),
        ),
      ),
  ]);
  const titles = new Map(pk.map((p) => [p.id, p.title]));
  const listingByHarvest = new Map(ls.map((l) => [l.harvestId, l.id]));
  return rows.map((h) => ({
    id: h.id,
    packageId: h.packageId,
    packageTitle: must(titles.get(h.packageId), 'paket panen'),
    productType: h.productType,
    quantity: h.quantity,
    unit: h.unit,
    harvestedAt: iso(h.harvestedAt),
    notes: h.notes,
    listingId: listingByHarvest.get(h.id) ?? null,
  }));
}

export async function loadListings(db: Db, rows: ListingRow[], baseUrl: string) {
  if (!rows.length) return [];
  const hv = await db
    .select()
    .from(harvests)
    .where(inArray(harvests.id, uniq(rows.map((r) => r.harvestId))));
  const pk = await db
    .select()
    .from(packages)
    .where(inArray(packages.id, uniq(hv.map((h) => h.packageId))));
  const [sp, ld] = await Promise.all([
    db
      .select({ id: species.id, name: species.name })
      .from(species)
      .where(inArray(species.id, uniq(pk.map((p) => p.speciesId)))),
    db
      .select({ id: lands.id, province: lands.province, regency: lands.regency })
      .from(lands)
      .where(inArray(lands.id, uniq(pk.map((p) => p.landId)))),
  ]);
  const hvMap = toMap(hv);
  const pkMap = toMap(pk);
  const spMap = toMap(sp);
  const ldMap = toMap(ld);
  return rows.map((l) => {
    const h = must(hvMap.get(l.harvestId), 'panen');
    const p = must(pkMap.get(h.packageId), 'paket');
    const land = must(ldMap.get(p.landId), 'lahan');
    return {
      id: l.id,
      harvestId: l.harvestId,
      title: l.title,
      productType: h.productType,
      speciesName: must(spMap.get(p.speciesId), 'jenis pohon').name,
      quantity: l.quantity,
      availableQuantity: l.availableQuantity,
      unit: h.unit,
      pricePerUnit: l.pricePerUnit,
      province: land.province,
      regency: land.regency,
      shippingNote: l.shippingNote,
      status: l.status,
      photoUrl: l.photoUploadId ? uploadUrl(baseUrl, l.photoUploadId) : null,
      createdAt: iso(l.createdAt),
    };
  });
}

export async function loadOrders(db: Db, rows: OrderRow[], baseUrl: string) {
  if (!rows.length) return [];
  const ls = await db
    .select()
    .from(listings)
    .where(inArray(listings.id, uniq(rows.map((r) => r.listingId))));
  const listingDtos = await loadListings(db, ls, baseUrl);
  const lsMap = new Map(listingDtos.map((l) => [l.id, l]));
  const buyers = await usersById(db, uniq(rows.map((r) => r.buyerId)));
  return rows.map((o) => ({
    id: o.id,
    listing: must(lsMap.get(o.listingId), 'hasil panen pesanan'),
    buyer: { id: o.buyerId, name: must(buyers.get(o.buyerId), 'pembeli').name },
    quantity: o.quantity,
    total: o.total,
    status: o.status,
    shippingAddress: o.shippingAddress,
    createdAt: iso(o.createdAt),
  }));
}

export async function loadDemands(db: Db, rows: DemandRow[]) {
  const buyers = await usersById(db, uniq(rows.map((r) => r.buyerId)));
  return rows.map((d) => ({
    id: d.id,
    buyer: { id: d.buyerId, name: must(buyers.get(d.buyerId), 'pembeli').name },
    type: d.type,
    commodity: d.commodity,
    productType: d.productType,
    volume: d.volume,
    unit: d.unit,
    intensity: d.intensity,
    targetPrice: d.targetPrice,
    specification: d.specification,
    status: d.status,
    createdAt: iso(d.createdAt),
  }));
}

export function ledgerDto(e: LedgerRow) {
  return {
    id: e.id,
    type: e.type,
    amount: e.amount,
    investmentId: e.investmentId,
    orderId: e.orderId,
    userId: e.userId,
    note: e.note,
    createdAt: iso(e.createdAt),
  };
}

export function notificationDto(n: NotificationRow) {
  return {
    id: n.id,
    title: n.title,
    body: n.body,
    link: n.link,
    readAt: isoOrNull(n.readAt),
    createdAt: iso(n.createdAt),
  };
}
