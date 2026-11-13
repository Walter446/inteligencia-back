import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import { Role } from '../../generated/prisma/client.js';

export interface AdminUserActivityItem {
  id: number;
  name: string;
  email: string;
  role: Role;
  createdAt: string;
  lastLoginAt: string | null;
  uploadsCount: number;
  aiCallsCount: number;
  pageViewsCount: number;
}

export interface DailyUsagePoint {
  date: string;
  pageViews: number;
  aiCalls: number;
  uploads: number;
}

export interface AdminOverviewResponse {
  summary: {
    totalPageViews: number;
    pageViewsLast24h: number;
    totalUsers: number;
    totalAdmins: number;
    totalUploads: number;
    totalAiCalls: number;
    aiEtlCalls: number;
    aiStorytellingCalls: number;
  };
  dailyUsage: DailyUsagePoint[];
  users: AdminUserActivityItem[];
}

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async recordPageView(
    path: string,
    userId: number | null,
  ): Promise<{ ok: boolean }> {
    const cleanPath = String(path ?? '/').slice(0, 120);
    await this.prisma.usage_Log.create({
      data: {
        user_id: userId,
        event_type: 'PAGE_VIEW',
        path: cleanPath,
      },
    });
    return { ok: true };
  }

  async getPlatformOverview(): Promise<AdminOverviewResponse> {
    const now = new Date();
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const last7d = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
    last7d.setUTCHours(0, 0, 0, 0);

    const [
      totalPageViews,
      pageViewsLast24h,
      totalUsers,
      totalAdmins,
      totalUploads,
      aiEtlCalls,
      aiStorytellingCalls,
      users,
      recentLogs,
      recentUploads,
    ] = await Promise.all([
      this.prisma.usage_Log.count({ where: { event_type: 'PAGE_VIEW' } }),
      this.prisma.usage_Log.count({
        where: { event_type: 'PAGE_VIEW', created_at: { gte: last24h } },
      }),
      this.prisma.user.count(),
      this.prisma.user.count({ where: { role: Role.ADMIN } }),
      this.prisma.upload_Job.count(),
      this.prisma.usage_Log.count({
        where: { event_type: 'AI_ETL_TRANSFORM' },
      }),
      this.prisma.usage_Log.count({
        where: { event_type: 'AI_STORYTELLING' },
      }),
      this.prisma.user.findMany({
        orderBy: { created_at: 'desc' },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          created_at: true,
          last_login_at: true,
          _count: {
            select: {
              uploadJobs: true,
            },
          },
        },
      }),
      this.prisma.usage_Log.findMany({
        where: {
          created_at: { gte: last7d },
          event_type: {
            in: ['PAGE_VIEW', 'AI_ETL_TRANSFORM', 'AI_STORYTELLING'],
          },
        },
        select: {
          user_id: true,
          event_type: true,
          created_at: true,
        },
      }),
      this.prisma.upload_Job.findMany({
        where: { created_at: { gte: last7d } },
        select: { created_at: true },
      }),
    ]);

    // Conteo histórico por usuario desde Usage_Log (sin tocar datos privados de negocio)
    const userLogCounts = await this.prisma.usage_Log.groupBy({
      by: ['user_id', 'event_type'],
      where: {
        user_id: { not: null },
        event_type: {
          in: ['PAGE_VIEW', 'AI_ETL_TRANSFORM', 'AI_STORYTELLING'],
        },
      },
      _count: { _all: true },
    });

    const userStatsMap = new Map<
      number,
      { pageViews: number; aiCalls: number }
    >();

    for (const row of userLogCounts) {
      if (row.user_id === null) continue;
      const entry = userStatsMap.get(row.user_id) ?? {
        pageViews: 0,
        aiCalls: 0,
      };
      if (row.event_type === 'PAGE_VIEW') {
        entry.pageViews += row._count._all;
      } else {
        entry.aiCalls += row._count._all;
      }
      userStatsMap.set(row.user_id, entry);
    }

    // Serie diaria últimos 7 días
    const dailyMap = new Map<string, DailyUsagePoint>();
    for (let i = 0; i < 7; i++) {
      const d = new Date(last7d.getTime() + i * 24 * 60 * 60 * 1000);
      const key = d.toISOString().slice(0, 10);
      dailyMap.set(key, {
        date: key,
        pageViews: 0,
        aiCalls: 0,
        uploads: 0,
      });
    }

    for (const log of recentLogs) {
      const key = log.created_at.toISOString().slice(0, 10);
      const bucket = dailyMap.get(key);
      if (!bucket) continue;
      if (log.event_type === 'PAGE_VIEW') {
        bucket.pageViews += 1;
      } else {
        bucket.aiCalls += 1;
      }
    }

    for (const upload of recentUploads) {
      const key = upload.created_at.toISOString().slice(0, 10);
      const bucket = dailyMap.get(key);
      if (bucket) bucket.uploads += 1;
    }

    return {
      summary: {
        totalPageViews,
        pageViewsLast24h,
        totalUsers,
        totalAdmins,
        totalUploads,
        totalAiCalls: aiEtlCalls + aiStorytellingCalls,
        aiEtlCalls,
        aiStorytellingCalls,
      },
      dailyUsage: Array.from(dailyMap.values()),
      users: users.map((u) => {
        const stats = userStatsMap.get(u.id) ?? { pageViews: 0, aiCalls: 0 };
        return {
          id: u.id,
          name: u.name,
          email: u.email,
          role: u.role,
          createdAt: u.created_at.toISOString(),
          lastLoginAt: u.last_login_at ? u.last_login_at.toISOString() : null,
          uploadsCount: u._count.uploadJobs,
          aiCallsCount: stats.aiCalls,
          pageViewsCount: stats.pageViews,
        };
      }),
    };
  }
}

