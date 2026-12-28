import type { CarePlan, FertilizerPlan, Milestone } from '../contract.js';

// Semua perhitungan memakai bilangan bulat rupiah. Tidak ada pecahan yang disimpan.
export const MANAGEMENT_FEE_PCT = 7.5;
export const SALE_COMMISSION_PCT = 5;
const FERTILIZER_X100: Record<FertilizerPlan, number> = { HEMAT: 90, STANDAR: 100, INTENSIF: 120 };
const CARE_X100: Record<CarePlan, number> = { DASAR: 100, LENGKAP: 115 };
export const RELEASE_PCT: Record<Milestone, number> = { PLANTING: 40, GROWING: 30, PRE_HARVEST: 30 };

export const DISCLAIMER =
  'Proyeksi hasil adalah perkiraan berupa rentang, bukan janji. Hasil panen dan harga jual bisa lebih rendah karena cuaca, hama, penyakit, atau pasar. Hasil tidak dijamin.';

export interface Quote {
  treeCount: number;
  unitPrice: number;
  subtotal: number;
  managementFee: number;
  total: number;
  projectionLow: number;
  projectionHigh: number;
  disclaimer: string;
}

export function computeQuote(input: {
  pricePerTree: number;
  treeCount: number;
  fertilizerPlan: FertilizerPlan;
  carePlan: CarePlan;
  projectionLowPerTree: number;
  projectionHighPerTree: number;
}): Quote {
  const unitPrice = Math.round(
    (input.pricePerTree * FERTILIZER_X100[input.fertilizerPlan] * CARE_X100[input.carePlan]) / 10_000,
  );
  const subtotal = unitPrice * input.treeCount;
  const managementFee = Math.round((subtotal * MANAGEMENT_FEE_PCT) / 100);
  return {
    treeCount: input.treeCount,
    unitPrice,
    subtotal,
    managementFee,
    total: subtotal + managementFee,
    projectionLow: input.projectionLowPerTree * input.treeCount,
    projectionHigh: input.projectionHighPerTree * input.treeCount,
    disclaimer: DISCLAIMER,
  };
}

/** Pencairan bertahap 40/30/30 dari subtotal. Tahap terakhir mengambil sisa agar jumlahnya tepat. */
export function releaseAmount(subtotal: number, milestone: Milestone): number {
  const planting = Math.floor((subtotal * RELEASE_PCT.PLANTING) / 100);
  const growing = Math.floor((subtotal * RELEASE_PCT.GROWING) / 100);
  if (milestone === 'PLANTING') return planting;
  if (milestone === 'GROWING') return growing;
  return subtotal - planting - growing;
}

export interface SplitParticipant {
  investmentId: string;
  investorId: string;
  treeCount: number;
  shareInvestorPct: number;
  shareFarmerPct: number;
}

export interface SaleSplit {
  commission: number;
  investors: { investmentId: string; investorId: string; amount: number }[];
  farmer: number;
  platform: number;
}

/**
 * Bagi hasil penjualan: komisi 5% dari kotor, sisanya dibagi menurut persentase yang dikunci
 * di tiap investasi, proporsional jumlah pohon. Semua dibulatkan ke bawah; sisa pembulatan
 * masuk ke NANDUR. Jumlah komisi + penanam + petani + NANDUR selalu sama persis dengan kotor.
 */
export function splitSale(gross: number, participants: SplitParticipant[]): SaleSplit {
  const commission = Math.round((gross * SALE_COMMISSION_PCT) / 100);
  const net = gross - commission;
  const totalTrees = participants.reduce((s, p) => s + p.treeCount, 0);
  if (totalTrees <= 0) return { commission, investors: [], farmer: 0, platform: net };
  const big = (n: number) => BigInt(n);
  const denom = big(totalTrees) * 100n;
  let farmerNumerator = 0n;
  const investors = participants.map((p) => {
    farmerNumerator += big(net) * big(p.treeCount) * big(p.shareFarmerPct);
    const amount = Number((big(net) * big(p.treeCount) * big(p.shareInvestorPct)) / denom);
    return { investmentId: p.investmentId, investorId: p.investorId, amount };
  });
  const farmer = Number(farmerNumerator / denom);
  const platform = net - farmer - investors.reduce((s, i) => s + i.amount, 0);
  return { commission, investors, farmer, platform };
}
