// Enum dan bentuk objek dari docs/KONTRAK-API.md. Dipakai untuk validasi masukan dan dokumentasi OpenAPI.
import { z } from 'zod';

export const ROLES = ['INVESTOR', 'FARMER', 'BUYER', 'ADMIN', 'MONITOR'] as const;
export const VERIFICATION_STATUSES = ['UNSUBMITTED', 'PENDING', 'VERIFIED', 'REJECTED'] as const;
export const SPECIES_CATEGORIES = ['KAYU', 'MULTIGUNA'] as const;
export const ELEVATION_ZONES = ['RENDAH', 'MENENGAH', 'TINGGI'] as const;
export const LAND_STATUSES = ['DRAFT', 'SUBMITTED', 'VERIFIED', 'REJECTED'] as const;
export const LAND_PURPOSES = ['PARTNER', 'OWN_SERVICE'] as const;
export const LAND_DOCUMENT_TYPES = ['SERTIFIKAT', 'SURAT_PENGANTAR', 'SURAT_PERNYATAAN', 'KTP'] as const;
export const PACKAGE_STATUSES = ['DRAFT', 'OPEN', 'FULL', 'CLOSED'] as const;
export const INVESTMENT_STATUSES = [
  'PENDING_PAYMENT',
  'FUNDED',
  'PLANTING',
  'GROWING',
  'HARVESTED',
  'COMPLETED',
  'CANCELLED',
] as const;
export const FERTILIZER_PLANS = ['HEMAT', 'STANDAR', 'INTENSIF'] as const;
export const CARE_PLANS = ['DASAR', 'LENGKAP'] as const;
export const HARVEST_METHODS = ['SEKALIGUS', 'BERTAHAP'] as const;
export const TREE_STATUSES = ['PLANNED', 'ALIVE', 'SICK', 'DEAD', 'HARVESTED'] as const;
export const ACTIVITY_TYPES = [
  'PENANAMAN',
  'PEMUPUKAN',
  'PERAWATAN',
  'PENGENDALIAN_HAMA',
  'PENGUKURAN',
  'PANEN',
] as const;
export const REPORT_STATUSES = ['SUBMITTED', 'APPROVED', 'NEEDS_REVISION'] as const;
export const TASK_STATUSES = ['TODO', 'DONE'] as const;
export const CONDITIONS = ['BAIK', 'CUKUP', 'BURUK'] as const;
export const CARE_CATEGORIES = ['PUPUK', 'SUPLEMEN', 'HERBISIDA', 'PESTISIDA', 'FUNGISIDA', 'PERAWATAN'] as const;
export const PRODUCT_TYPES = ['BUAH', 'KAYU', 'LAIN'] as const;
export const LISTING_STATUSES = ['OPEN', 'SOLD', 'CLOSED'] as const;
export const DEMAND_TYPES = ['ONE_TIME', 'REGULAR'] as const;
export const DEMAND_STATUSES = ['OPEN', 'MATCHED', 'CLOSED'] as const;
export const ORDER_STATUSES = ['PENDING', 'CONFIRMED', 'SHIPPED', 'COMPLETED', 'CANCELLED'] as const;
export const LEDGER_TYPES = [
  'DEPOSIT',
  'MANAGEMENT_FEE',
  'RELEASE_TO_FARMER',
  'REFUND',
  'SALE_COMMISSION',
  'PAYOUT_INVESTOR',
  'PAYOUT_FARMER',
  'PAYOUT_PLATFORM',
] as const;
export const MILESTONES = ['PLANTING', 'GROWING', 'PRE_HARVEST'] as const;
export const VISIBILITIES = ['PUBLIC', 'PRIVATE'] as const;

export type Role = (typeof ROLES)[number];
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export type SpeciesCategory = (typeof SPECIES_CATEGORIES)[number];
export type ElevationZone = (typeof ELEVATION_ZONES)[number];
export type LandStatus = (typeof LAND_STATUSES)[number];
export type LandPurpose = (typeof LAND_PURPOSES)[number];
export type LandDocumentType = (typeof LAND_DOCUMENT_TYPES)[number];
export type PackageStatus = (typeof PACKAGE_STATUSES)[number];
export type InvestmentStatus = (typeof INVESTMENT_STATUSES)[number];
export type FertilizerPlan = (typeof FERTILIZER_PLANS)[number];
export type CarePlan = (typeof CARE_PLANS)[number];
export type HarvestMethod = (typeof HARVEST_METHODS)[number];
export type TreeStatus = (typeof TREE_STATUSES)[number];
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
export type ReportStatus = (typeof REPORT_STATUSES)[number];
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type Condition = (typeof CONDITIONS)[number];
export type CareCategory = (typeof CARE_CATEGORIES)[number];
export type ProductType = (typeof PRODUCT_TYPES)[number];
export type ListingStatus = (typeof LISTING_STATUSES)[number];
export type DemandType = (typeof DEMAND_TYPES)[number];
export type DemandStatus = (typeof DEMAND_STATUSES)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type LedgerType = (typeof LEDGER_TYPES)[number];
export type Milestone = (typeof MILESTONES)[number];
export type Visibility = (typeof VISIBILITIES)[number];

// ---------- Objek keluaran (untuk OpenAPI) ----------
const uuid = z.uuid();
const iso = z.string().describe('ISO 8601 UTC');
const rupiah = z.number().int().describe('Rupiah bulat');
const ref = z.object({ id: uuid, name: z.string() });

export const UserDto = z.object({
  id: uuid,
  name: z.string(),
  email: z.string(),
  phone: z.string(),
  role: z.enum(ROLES),
  verificationStatus: z.enum(VERIFICATION_STATUSES),
  createdAt: iso,
  avatarUrl: z.string().nullable(),
  address: z.string().nullable(),
  isDemo: z.boolean().describe('Akun contoh bersama: kata sandi dan sesi orang lain tidak bisa diubah'),
  demo: z.literal(true).optional().describe('Hanya ada pada akun contoh saat DEMO_MODE'),
});

/** Isi berkas data contoh: Species tanpa id dan imageUrl. */
export const SpeciesSeed = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  latinName: z.string().min(1),
  category: z.enum(SPECIES_CATEGORIES),
  description: z.string().min(1),
  elevationMin: z.number().int(),
  elevationMax: z.number().int(),
  elevationZones: z.array(z.enum(ELEVATION_ZONES)).min(1),
  soil: z.string(),
  phMin: z.number(),
  phMax: z.number(),
  harvestYearsMin: z.number(),
  harvestYearsMax: z.number(),
  productTypes: z.array(z.enum(PRODUCT_TYPES)).min(1),
  yieldPerTree: z.string(),
  marketNote: z.string(),
  risks: z.array(z.string()),
  spacingOptions: z.array(z.string().min(1)).min(1),
});
export const SpeciesDto = SpeciesSeed.extend({ id: uuid, imageUrl: z.string().nullable() });

/** Isi berkas data contoh: CareItem tanpa id. */
export const CareItemSeed = z.object({
  category: z.enum(CARE_CATEGORIES),
  name: z.string().min(1),
  purpose: z.string(),
  benefit: z.string(),
  dosage: z.string(),
  method: z.string(),
  timing: z.string(),
  priceNote: z.string(),
  speciesSlugs: z.array(z.string()),
});
export const CareItemDto = CareItemSeed.extend({ id: uuid });

export const LandDto = z.object({
  id: uuid,
  ownerId: uuid,
  ownerName: z.string(),
  name: z.string(),
  purpose: z.enum(LAND_PURPOSES),
  status: z.enum(LAND_STATUSES),
  province: z.string(),
  regency: z.string(),
  district: z.string(),
  address: z.string(),
  areaHa: z.number(),
  elevationM: z.number(),
  zone: z.enum(ELEVATION_ZONES),
  soilType: z.string(),
  soilPh: z.number().nullable(),
  lat: z.number(),
  lng: z.number(),
  access: z.string(),
  infrastructure: z.array(z.string()),
  existingTrees: z.string(),
  photoIds: z.array(uuid),
  documents: z
    .array(z.object({ type: z.enum(LAND_DOCUMENT_TYPES), uploadId: uuid }))
    .optional()
    .describe('Hanya untuk pemilik dan admin'),
  rejectionReason: z.string().nullable(),
  createdAt: iso,
});

export const PackageDto = z.object({
  id: uuid,
  title: z.string(),
  status: z.enum(PACKAGE_STATUSES),
  species: SpeciesDto,
  land: LandDto,
  farmer: ref,
  pricePerTree: rupiah,
  totalSlots: z.number().int(),
  availableSlots: z.number().int(),
  minTrees: z.number().int(),
  durationMonths: z.number().int(),
  spacingOptions: z.array(z.string()),
  shareInvestorPct: z.number().int(),
  shareFarmerPct: z.number().int(),
  sharePlatformPct: z.number().int(),
  projectionLowPerTree: rupiah,
  projectionHighPerTree: rupiah,
  description: z.string(),
  reservedForUserId: uuid.nullable(),
});

export const QuoteDto = z.object({
  treeCount: z.number().int(),
  unitPrice: rupiah,
  subtotal: rupiah,
  managementFee: rupiah,
  total: rupiah,
  projectionLow: rupiah,
  projectionHigh: rupiah,
  disclaimer: z.string(),
});

export const InvestmentDto = z.object({
  id: uuid,
  code: z.string(),
  package: PackageDto,
  treeCount: z.number().int(),
  spacing: z.string(),
  fertilizerPlan: z.enum(FERTILIZER_PLANS),
  carePlan: z.enum(CARE_PLANS),
  harvestMethod: z.enum(HARVEST_METHODS),
  unitPrice: rupiah,
  subtotal: rupiah,
  managementFee: rupiah,
  total: rupiah,
  status: z.enum(INVESTMENT_STATUSES),
  shareInvestorPct: z.number().int(),
  shareFarmerPct: z.number().int(),
  sharePlatformPct: z.number().int(),
  escrowBalance: rupiah,
  agreedAt: iso,
  paidAt: iso.nullable(),
  plantedAt: iso.nullable(),
  progressPct: z.number().int(),
  createdAt: iso,
});

export const TreeDto = z.object({
  id: uuid,
  code: z.string(),
  investmentId: uuid,
  speciesName: z.string(),
  status: z.enum(TREE_STATUSES),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  plantedAt: iso.nullable(),
  latestHeightCm: z.number().nullable(),
  latestDiameterCm: z.number().nullable(),
  latestPhotoUrl: z.string().nullable(),
});

export const ReportDto = z.object({
  id: uuid,
  clientId: uuid,
  investmentId: uuid,
  treeId: uuid.nullable(),
  farmer: ref,
  activity: z.enum(ACTIVITY_TYPES),
  occurredAt: iso,
  notes: z.string(),
  heightCm: z.number().nullable(),
  diameterCm: z.number().nullable(),
  condition: z.enum(CONDITIONS).nullable(),
  leafCondition: z.enum(CONDITIONS).nullable(),
  stemCondition: z.enum(CONDITIONS).nullable(),
  hasFlower: z.boolean(),
  hasFruit: z.boolean(),
  inputName: z.string().nullable(),
  inputDose: z.string().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  photos: z.array(z.object({ id: uuid, url: z.string() })),
  status: z.enum(REPORT_STATUSES),
  reviewNote: z.string().nullable(),
  recommendation: z.string().nullable(),
  createdAt: iso,
});

/** Hasil kunjungan tim monitoring. Tanggal berupa hari kalender (YYYY-MM-DD). */
export const InspectionDto = z.object({
  id: uuid,
  investmentId: uuid,
  investmentCode: z.string(),
  packageTitle: z.string(),
  monitor: ref,
  visitedOn: z.iso.date(),
  treeCount: z.number().int(),
  aliveCount: z.number().int(),
  avgHeightCm: z.number().nullable(),
  avgDiameterCm: z.number().nullable(),
  condition: z.enum(CONDITIONS),
  notes: z.string(),
  photos: z.array(z.object({ id: uuid, url: z.string() })),
  createdAt: iso,
});

/** Satu kebun dalam jadwal monitoring. Tidak memuat identitas penanam. */
export const MonitoringScheduleDto = z.object({
  investmentId: uuid,
  investmentCode: z.string(),
  packageTitle: z.string(),
  speciesName: z.string(),
  treeCount: z.number().int(),
  land: z.object({ name: z.string(), district: z.string(), regency: z.string(), province: z.string(), access: z.string() }),
  plantedOn: z.iso.date(),
  lastVisitOn: z.iso.date().nullable(),
  nextVisitOn: z.iso.date(),
  overdue: z.boolean(),
});

export const TreeDetailDto = TreeDto.extend({ reports: z.array(ReportDto) });

export const TaskDto = z.object({
  id: uuid,
  investmentId: uuid,
  investmentCode: z.string(),
  title: z.string(),
  activity: z.enum(ACTIVITY_TYPES),
  instructions: z.string(),
  dueDate: iso,
  status: z.enum(TASK_STATUSES),
  farmerId: uuid,
});

export const HarvestDto = z.object({
  id: uuid,
  packageId: uuid,
  packageTitle: z.string(),
  productType: z.enum(PRODUCT_TYPES),
  quantity: z.number().int(),
  unit: z.string(),
  harvestedAt: iso,
  notes: z.string(),
  listingId: uuid.nullable(),
});

export const ListingDto = z.object({
  id: uuid,
  harvestId: uuid,
  title: z.string(),
  productType: z.enum(PRODUCT_TYPES),
  speciesName: z.string(),
  quantity: z.number().int(),
  availableQuantity: z.number().int(),
  unit: z.string(),
  pricePerUnit: rupiah,
  province: z.string(),
  regency: z.string(),
  shippingNote: z.string(),
  status: z.enum(LISTING_STATUSES),
  photoUrl: z.string().nullable(),
  createdAt: iso,
});

export const DemandDto = z.object({
  id: uuid,
  buyer: ref,
  type: z.enum(DEMAND_TYPES),
  commodity: z.string(),
  productType: z.enum(PRODUCT_TYPES),
  volume: z.number(),
  unit: z.string(),
  intensity: z.string().nullable(),
  targetPrice: rupiah,
  specification: z.string(),
  status: z.enum(DEMAND_STATUSES),
  createdAt: iso,
});

export const OrderDto = z.object({
  id: uuid,
  listing: ListingDto,
  buyer: ref,
  quantity: z.number().int(),
  total: rupiah,
  status: z.enum(ORDER_STATUSES),
  shippingAddress: z.string(),
  createdAt: iso,
});

export const LedgerEntryDto = z.object({
  id: uuid,
  type: z.enum(LEDGER_TYPES),
  amount: rupiah,
  investmentId: uuid.nullable(),
  orderId: uuid.nullable(),
  userId: uuid.nullable(),
  note: z.string(),
  createdAt: iso,
});

export const NotificationDto = z.object({
  id: uuid,
  title: z.string(),
  body: z.string(),
  link: z.string().nullable(),
  readAt: iso.nullable(),
  createdAt: iso,
});

export const AuthResultDto = z.object({ user: UserDto, accessToken: z.string(), refreshToken: z.string() });
