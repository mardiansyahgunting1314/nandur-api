import { z } from 'zod';
import { CONDITIONS, InspectionDto, MonitoringScheduleDto } from '../contract.js';
import { IdParams, PageQuery, listResult, pageOf, type Api } from '../lib/http.js';
import { uploadUrl } from '../serializers.js';
import { createInspection, loadInspections, loadSchedule } from '../services/monitoring.js';
import { accessInvestment } from './investments.js';

const TEAM = ['MONITOR', 'ADMIN'] as const;

export function monitoringRoutes(api: Api) {
  api.auth(
    {
      method: 'GET',
      url: '/monitoring/schedule',
      tag: 'Monitoring',
      summary: 'Jadwal kunjungan tiap 3 bulan untuk kebun yang sedang tumbuh, yang paling dekat atau terlambat dulu',
      roles: TEAM,
      query: PageQuery,
      response: MonitoringScheduleDto,
      list: true,
    },
    async ({ db, query }) => {
      const all = await loadSchedule(db);
      const { limit, offset } = pageOf(query);
      return listResult(all.slice(offset, offset + limit), query, all.length);
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/monitoring/inspections',
      tag: 'Monitoring',
      summary: 'Hasil monitoring kondisi, terbaru dulu',
      roles: TEAM,
      query: PageQuery.extend({ investmentId: z.uuid().optional() }),
      response: InspectionDto,
      list: true,
    },
    async ({ db, query, baseUrl }) => {
      const { items, total } = await loadInspections(db, { investmentId: query.investmentId }, pageOf(query), (id) => uploadUrl(baseUrl, id));
      return listResult(items, query, total);
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/monitoring/inspections',
      tag: 'Monitoring',
      summary: 'Catat kunjungan. Paling banyak satu per kebun per hari; langsung terlihat oleh penanam',
      roles: ['MONITOR'],
      body: z.object({
        investmentId: z.uuid(),
        visitedOn: z.iso.date(),
        aliveCount: z.number().int().min(0),
        avgHeightCm: z.number().positive().max(10_000).nullish(),
        avgDiameterCm: z.number().positive().max(1_000).nullish(),
        condition: z.enum(CONDITIONS),
        notes: z.string().trim().min(1).max(2000),
        photoIds: z.array(z.uuid()).min(1).max(6),
      }),
      response: InspectionDto,
    },
    async ({ db, user, body, baseUrl }) => {
      const row = await createInspection(db, user, body);
      const { items } = await loadInspections(db, { investmentId: row.investmentId }, { limit: 100, offset: 0 }, (id) => uploadUrl(baseUrl, id));
      return { status: 201, data: items.find((i) => i.id === row.id) };
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/investments/:id/inspections',
      tag: 'Monitoring',
      summary: 'Hasil monitoring kondisi satu investasi, untuk penanam pemilik, Cultivator Online yang merawat, dan admin',
      params: IdParams,
      query: PageQuery,
      response: InspectionDto,
      list: true,
    },
    async ({ db, user, params, query, baseUrl }) => {
      const { inv } = await accessInvestment(db, user, params.id);
      const { items, total } = await loadInspections(db, { investmentId: inv.id }, pageOf(query), (id) => uploadUrl(baseUrl, id));
      return listResult(items, query, total);
    },
  );
}
