import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isFeatureEnabled } from '@/lib/feature-flags';

export const dynamic = 'force-dynamic';

function isAuthorizedCronRequest(request: NextRequest): boolean {
  const expectedSecret = process.env.CRON_SECRET;
  if (!expectedSecret) return true;

  const authHeader = request.headers.get('authorization');
  if (!authHeader) return false;

  return authHeader === `Bearer ${expectedSecret}`;
}

/**
 * GET|POST /api/cron/expire-posts
 * Marca como EXPIRED los posts APPROVED vencidos.
 * Vercel Cron invoca con GET; POST se mantiene para ejecuciones manuales.
 * No hace nada si el flag EXPIRE_AUTOMATIC está deshabilitado.
 */
export async function GET(request: NextRequest) {
  return POST(request);
}

export async function POST(request: NextRequest) {
  try {
    if (!isAuthorizedCronRequest(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const now = new Date();

    if (!(await isFeatureEnabled('EXPIRE_AUTOMATIC'))) {
      return NextResponse.json({
        expiredCount: 0,
        skipped: true,
        processedAt: now.toISOString(),
      });
    }

    const result = await prisma.post.updateMany({
      where: {
        status: 'APPROVED',
        expiresAt: { lte: now },
      },
      data: {
        status: 'EXPIRED',
      },
    });

    return NextResponse.json({
      expiredCount: result.count,
      processedAt: now.toISOString(),
    });
  } catch (error) {
    console.error('Error expiring posts via cron:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
