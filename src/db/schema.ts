import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  ActivityType,
  CareCategory,
  CarePlan,
  Condition,
  DemandStatus,
  DemandType,
  ElevationZone,
  FertilizerPlan,
  HarvestMethod,
  InvestmentStatus,
  LandDocumentType,
  LandPurpose,
  LandStatus,
  LedgerType,
  ListingStatus,
  Milestone,
  OrderStatus,
  PackageStatus,
  ProductType,
  ReportStatus,
  Role,
  SpeciesCategory,
  TaskStatus,
  TreeStatus,
  VerificationStatus,
  Visibility,
} from '../contract.js';

// Catatan: nama kolom memakai snake_case lewat opsi `casing` Drizzle.
// Semua uang disimpan sebagai bigint (rupiah bulat).

const id = () => uuid().primaryKey().defaultRandom();
const createdAt = () => timestamp({ withTimezone: true, mode: 'date' }).notNull().defaultNow();
const ts = () => timestamp({ withTimezone: true, mode: 'date' });
const money = () => bigint({ mode: 'number' });

export const users = pgTable('users', {
  id: id(),
  name: text().notNull(),
  email: text().notNull().unique(),
  phone: text().notNull(),
  role: text().$type<Role>().notNull(),
  passwordHash: text().notNull(),
  verificationStatus: text().$type<VerificationStatus>().notNull().default('UNSUBMITTED'),
  // Data verifikasi. Nomor KTP dan rekening dienkripsi (AES-256-GCM); hanya 4 digit akhir disimpan terbuka.
  idNumberEnc: text(),
  idNumberLast4: text(),
  bankName: text(),
  bankAccountEnc: text(),
  bankAccountLast4: text(),
  bankHolder: text(),
  ktpUploadId: uuid(),
  verificationSubmittedAt: ts(),
  verificationReason: text(),
  // Akun contoh yang boleh memakai "Ganti peran" saat DEMO_MODE. Hanya diisi oleh perintah seed.
  isDemo: boolean().notNull().default(false),
  address: text(),
  avatarUploadId: uuid(),
  // Preferensi notifikasi di aplikasi. Notifikasi keamanan selalu dikirim.
  notifyReports: boolean().notNull().default(true),
  notifyFunds: boolean().notNull().default(true),
  notifyMarket: boolean().notNull().default(true),
  createdAt: createdAt(),
});

/**
 * Satu sesi masuk = satu rangkaian refresh token (`id` = `refresh_tokens.family_id`).
 * Access token membawa id sesi; sesi yang dicabut langsung ditolak. IP tidak disimpan.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    device: text().notNull(),
    createdAt: createdAt(),
    lastUsedAt: ts().notNull().defaultNow(),
    expiresAt: ts().notNull(),
    revokedAt: ts(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    familyId: uuid().notNull(),
    tokenHash: text().notNull().unique(),
    expiresAt: ts().notNull(),
    usedAt: ts(),
    revokedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index('refresh_tokens_family_idx').on(t.familyId), index('refresh_tokens_user_idx').on(t.userId)],
);

/**
 * Kode atur ulang kata sandi (6 angka). Hanya HMAC-nya yang disimpan. Tiap pengguna paling banyak
 * punya satu kode aktif: kode baru membatalkan yang lama. `attempts` dinaikkan secara atomik.
 */
export const passwordResetCodes = pgTable(
  'password_reset_codes',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text().notNull(),
    expiresAt: ts().notNull(),
    attempts: integer().notNull().default(0),
    usedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index('password_reset_codes_user_idx').on(t.userId, t.createdAt)],
);

export const uploads = pgTable(
  'uploads',
  {
    id: id(),
    ownerId: uuid()
      .notNull()
      .references(() => users.id),
    visibility: text().$type<Visibility>().notNull(),
    mime: text().notNull(),
    size: integer().notNull(),
    storageKey: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('uploads_owner_idx').on(t.ownerId)],
);

export const species = pgTable('species', {
  id: id(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  latinName: text().notNull(),
  category: text().$type<SpeciesCategory>().notNull(),
  description: text().notNull(),
  elevationMin: integer().notNull(),
  elevationMax: integer().notNull(),
  elevationZones: jsonb().$type<ElevationZone[]>().notNull(),
  soil: text().notNull(),
  phMin: doublePrecision().notNull(),
  phMax: doublePrecision().notNull(),
  harvestYearsMin: doublePrecision().notNull(),
  harvestYearsMax: doublePrecision().notNull(),
  productTypes: jsonb().$type<ProductType[]>().notNull(),
  yieldPerTree: text().notNull(),
  marketNote: text().notNull(),
  risks: jsonb().$type<string[]>().notNull(),
  spacingOptions: jsonb().$type<string[]>().notNull(),
  imageUploadId: uuid(),
  createdAt: createdAt(),
});

export const careItems = pgTable('care_items', {
  id: id(),
  category: text().$type<CareCategory>().notNull(),
  name: text().notNull(),
  purpose: text().notNull(),
  benefit: text().notNull(),
  dosage: text().notNull(),
  method: text().notNull(),
  timing: text().notNull(),
  priceNote: text().notNull(),
  speciesSlugs: jsonb().$type<string[]>().notNull(),
  sortOrder: integer().notNull().default(0),
});

export const lands = pgTable(
  'lands',
  {
    id: id(),
    ownerId: uuid()
      .notNull()
      .references(() => users.id),
    name: text().notNull(),
    purpose: text().$type<LandPurpose>().notNull(),
    status: text().$type<LandStatus>().notNull().default('DRAFT'),
    province: text().notNull(),
    regency: text().notNull(),
    district: text().notNull(),
    address: text().notNull(),
    areaHa: doublePrecision().notNull(),
    elevationM: integer().notNull(),
    zone: text().$type<ElevationZone>().notNull(),
    soilType: text().notNull(),
    soilPh: doublePrecision(),
    lat: doublePrecision().notNull(),
    lng: doublePrecision().notNull(),
    access: text().notNull(),
    infrastructure: jsonb().$type<string[]>().notNull(),
    existingTrees: text().notNull(),
    photoIds: jsonb().$type<string[]>().notNull(),
    documents: jsonb().$type<{ type: LandDocumentType; uploadId: string }[]>().notNull(),
    rejectionReason: text(),
    createdAt: createdAt(),
  },
  (t) => [index('lands_owner_idx').on(t.ownerId), index('lands_status_idx').on(t.status)],
);

export const packages = pgTable(
  'packages',
  {
    id: id(),
    title: text().notNull(),
    status: text().$type<PackageStatus>().notNull().default('DRAFT'),
    speciesId: uuid()
      .notNull()
      .references(() => species.id),
    landId: uuid()
      .notNull()
      .references(() => lands.id),
    farmerId: uuid()
      .notNull()
      .references(() => users.id),
    pricePerTree: money().notNull(),
    totalSlots: integer().notNull(),
    availableSlots: integer().notNull(),
    minTrees: integer().notNull(),
    durationMonths: integer().notNull(),
    spacingOptions: jsonb().$type<string[]>().notNull(),
    shareInvestorPct: integer().notNull(),
    shareFarmerPct: integer().notNull(),
    sharePlatformPct: integer().notNull(),
    projectionLowPerTree: money().notNull(),
    projectionHighPerTree: money().notNull(),
    description: text().notNull(),
    reservedForUserId: uuid().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('packages_status_idx').on(t.status),
    index('packages_farmer_idx').on(t.farmerId),
    // Pengaman terakhir terhadap penjualan slot berlebih.
    check('packages_slots_chk', sql`${t.availableSlots} >= 0 AND ${t.availableSlots} <= ${t.totalSlots}`),
    check('packages_price_chk', sql`${t.pricePerTree} > 0`),
  ],
);

export const investments = pgTable(
  'investments',
  {
    id: id(),
    code: text().notNull().unique(),
    investorId: uuid()
      .notNull()
      .references(() => users.id),
    packageId: uuid()
      .notNull()
      .references(() => packages.id),
    treeCount: integer().notNull(),
    spacing: text().notNull(),
    fertilizerPlan: text().$type<FertilizerPlan>().notNull(),
    carePlan: text().$type<CarePlan>().notNull(),
    harvestMethod: text().$type<HarvestMethod>().notNull(),
    unitPrice: money().notNull(),
    subtotal: money().notNull(),
    managementFee: money().notNull(),
    total: money().notNull(),
    status: text().$type<InvestmentStatus>().notNull().default('PENDING_PAYMENT'),
    shareInvestorPct: integer().notNull(),
    shareFarmerPct: integer().notNull(),
    sharePlatformPct: integer().notNull(),
    escrowBalance: money().notNull().default(0),
    agreedAt: ts().notNull(),
    paidAt: ts(),
    plantedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [
    index('investments_investor_idx').on(t.investorId),
    index('investments_package_idx').on(t.packageId),
    check('investments_escrow_chk', sql`${t.escrowBalance} >= 0`),
    check('investments_total_chk', sql`${t.total} = ${t.subtotal} + ${t.managementFee}`),
  ],
);

export const trees = pgTable(
  'trees',
  {
    id: id(),
    code: text().notNull().unique(),
    investmentId: uuid()
      .notNull()
      .references(() => investments.id),
    seq: integer().notNull(),
    status: text().$type<TreeStatus>().notNull().default('PLANNED'),
    lat: doublePrecision(),
    lng: doublePrecision(),
    plantedAt: ts(),
    latestHeightCm: doublePrecision(),
    latestDiameterCm: doublePrecision(),
    latestPhotoUploadId: uuid(),
  },
  (t) => [uniqueIndex('trees_investment_seq_uq').on(t.investmentId, t.seq)],
);

export const reports = pgTable(
  'reports',
  {
    id: id(),
    // Dibuat di perangkat; menjamin kiriman ulang saat sinyal buruk tidak menggandakan laporan.
    clientId: uuid().notNull().unique(),
    investmentId: uuid()
      .notNull()
      .references(() => investments.id),
    treeId: uuid().references(() => trees.id),
    farmerId: uuid()
      .notNull()
      .references(() => users.id),
    activity: text().$type<ActivityType>().notNull(),
    occurredAt: ts().notNull(),
    notes: text().notNull(),
    heightCm: doublePrecision(),
    diameterCm: doublePrecision(),
    condition: text().$type<Condition>(),
    leafCondition: text().$type<Condition>(),
    stemCondition: text().$type<Condition>(),
    hasFlower: boolean().notNull().default(false),
    hasFruit: boolean().notNull().default(false),
    inputName: text(),
    inputDose: text(),
    lat: doublePrecision(),
    lng: doublePrecision(),
    photoIds: jsonb().$type<string[]>().notNull(),
    status: text().$type<ReportStatus>().notNull().default('SUBMITTED'),
    reviewNote: text(),
    recommendation: text(),
    createdAt: createdAt(),
  },
  (t) => [
    index('reports_investment_idx').on(t.investmentId),
    index('reports_farmer_idx').on(t.farmerId),
    index('reports_status_idx').on(t.status),
  ],
);

/** Monitoring kondisi: kunjungan berkala tim monitoring, terpisah dari laporan pekerjaan Cultivator Online. */
export const inspections = pgTable(
  'inspections',
  {
    id: id(),
    investmentId: uuid()
      .notNull()
      .references(() => investments.id),
    monitorId: uuid()
      .notNull()
      .references(() => users.id),
    visitedOn: date({ mode: 'string' }).notNull(),
    aliveCount: integer().notNull(),
    avgHeightCm: doublePrecision(),
    avgDiameterCm: doublePrecision(),
    condition: text().$type<Condition>().notNull(),
    notes: text().notNull(),
    photoIds: jsonb().$type<string[]>().notNull(),
    createdAt: createdAt(),
  },
  // Satu kebun paling banyak satu hasil per hari: kiriman ganda ditolak basis data.
  (t) => [uniqueIndex('inspections_investment_day_idx').on(t.investmentId, t.visitedOn)],
);

export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    investmentId: uuid()
      .notNull()
      .references(() => investments.id),
    farmerId: uuid()
      .notNull()
      .references(() => users.id),
    title: text().notNull(),
    activity: text().$type<ActivityType>().notNull(),
    instructions: text().notNull(),
    dueDate: ts().notNull(),
    status: text().$type<TaskStatus>().notNull().default('TODO'),
    doneAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index('tasks_farmer_idx').on(t.farmerId, t.status)],
);

export const harvests = pgTable(
  'harvests',
  {
    id: id(),
    packageId: uuid()
      .notNull()
      .references(() => packages.id),
    farmerId: uuid()
      .notNull()
      .references(() => users.id),
    productType: text().$type<ProductType>().notNull(),
    quantity: integer().notNull(),
    unit: text().notNull(),
    harvestedAt: ts().notNull(),
    notes: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('harvests_package_idx').on(t.packageId), check('harvests_qty_chk', sql`${t.quantity} > 0`)],
);

/** Investasi yang ikut dalam sebuah panen; dasar pembagian hasil. */
export const harvestInvestments = pgTable(
  'harvest_investments',
  {
    harvestId: uuid()
      .notNull()
      .references(() => harvests.id),
    investmentId: uuid()
      .notNull()
      .references(() => investments.id),
  },
  (t) => [primaryKey({ columns: [t.harvestId, t.investmentId] })],
);

export const listings = pgTable(
  'listings',
  {
    id: id(),
    harvestId: uuid()
      .notNull()
      .unique()
      .references(() => harvests.id),
    sellerId: uuid()
      .notNull()
      .references(() => users.id),
    title: text().notNull(),
    quantity: integer().notNull(),
    availableQuantity: integer().notNull(),
    pricePerUnit: money().notNull(),
    shippingNote: text().notNull(),
    status: text().$type<ListingStatus>().notNull().default('OPEN'),
    photoUploadId: uuid(),
    createdAt: createdAt(),
  },
  (t) => [
    index('listings_status_idx').on(t.status),
    // Pengaman terakhir terhadap penjualan stok berlebih.
    check('listings_stock_chk', sql`${t.availableQuantity} >= 0 AND ${t.availableQuantity} <= ${t.quantity}`),
  ],
);

export const demands = pgTable(
  'demands',
  {
    id: id(),
    buyerId: uuid()
      .notNull()
      .references(() => users.id),
    type: text().$type<DemandType>().notNull(),
    commodity: text().notNull(),
    productType: text().$type<ProductType>().notNull(),
    volume: doublePrecision().notNull(),
    unit: text().notNull(),
    intensity: text(),
    targetPrice: money().notNull(),
    specification: text().notNull(),
    status: text().$type<DemandStatus>().notNull().default('OPEN'),
    createdAt: createdAt(),
  },
  (t) => [index('demands_buyer_idx').on(t.buyerId)],
);

export const orders = pgTable(
  'orders',
  {
    id: id(),
    listingId: uuid()
      .notNull()
      .references(() => listings.id),
    buyerId: uuid()
      .notNull()
      .references(() => users.id),
    sellerId: uuid()
      .notNull()
      .references(() => users.id),
    quantity: integer().notNull(),
    total: money().notNull(),
    status: text().$type<OrderStatus>().notNull().default('PENDING'),
    shippingAddress: text().notNull(),
    completedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [
    index('orders_buyer_idx').on(t.buyerId),
    index('orders_seller_idx').on(t.sellerId),
    index('orders_listing_idx').on(t.listingId),
    check('orders_qty_chk', sql`${t.quantity} > 0`),
  ],
);

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: id(),
    type: text().$type<LedgerType>().notNull(),
    amount: money().notNull(),
    investmentId: uuid().references(() => investments.id),
    orderId: uuid().references(() => orders.id),
    userId: uuid().references(() => users.id),
    milestone: text().$type<Milestone>(),
    note: text().notNull(),
    // Kunci unik per peristiwa uang: pembayaran, pencairan, atau bagi hasil yang sama
    // tidak mungkin tercatat dua kali walaupun permintaan dikirim berulang atau bersamaan.
    idempotencyKey: text().notNull().unique(),
    createdAt: createdAt(),
  },
  (t) => [
    index('ledger_investment_idx').on(t.investmentId),
    index('ledger_order_idx').on(t.orderId),
    index('ledger_user_idx').on(t.userId),
    check('ledger_amount_chk', sql`${t.amount} >= 0`),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    body: text().notNull(),
    link: text(),
    readAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_user_idx').on(t.userId, t.createdAt)],
);

export type UserRow = typeof users.$inferSelect;
export type UploadRow = typeof uploads.$inferSelect;
export type SpeciesRow = typeof species.$inferSelect;
export type CareItemRow = typeof careItems.$inferSelect;
export type LandRow = typeof lands.$inferSelect;
export type PackageRow = typeof packages.$inferSelect;
export type InvestmentRow = typeof investments.$inferSelect;
export type TreeRow = typeof trees.$inferSelect;
export type ReportRow = typeof reports.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type HarvestRow = typeof harvests.$inferSelect;
export type ListingRow = typeof listings.$inferSelect;
export type DemandRow = typeof demands.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;
export type LedgerRow = typeof ledgerEntries.$inferSelect;
export type NotificationRow = typeof notifications.$inferSelect;
