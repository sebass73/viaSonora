import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { createPostSchema, searchPostsSchema } from '@/lib/validation';
import { getPublicLatLng } from '@/lib/privacy';
import { isFeatureEnabled } from '@/lib/feature-flags';

export const dynamic = 'force-dynamic';

// GET: Listar posts públicos (APPROVED y no expirados) o mis posts
export async function GET(request: NextRequest) {
  try {
    const session = await auth();
    const { searchParams } = new URL(request.url);
    
    const myPosts = searchParams.get('my') === 'true';
    
    // Si es "mis posts", requiere auth
    if (myPosts) {
      if (!session?.user?.id) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }

      const page = parseInt(searchParams.get('page') || '1', 10);
      const pageSize = parseInt(searchParams.get('pageSize') || '12', 10);
      
      const skip = (page - 1) * pageSize;

      // Obtener total de registros
      const total = await prisma.post.count({
        where: { ownerId: session.user.id },
      });

      const posts = await prisma.post.findMany({
        where: { ownerId: session.user.id },
        include: {
          instrument: {
            include: {
              category: true,
              photos: {
                orderBy: { order: 'asc' },
                take: 1,
              },
              locations: {
                where: { isPrimary: true },
                take: 1,
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      });

      const totalPages = Math.ceil(total / pageSize);

      return NextResponse.json({
        data: posts,
        pagination: {
          total,
          page,
          pageSize,
          totalPages,
        },
      });
    }

    // Posts públicos: solo APPROVED y no expirados
    const now = new Date();
    const search = searchParams.get('search');
    const city = searchParams.get('city');
    const categoryId = searchParams.get('categoryId');
    const page = parseInt(searchParams.get('page') || '1', 10);
    const pageSize = parseInt(searchParams.get('pageSize') || '12', 10);
    
    const skip = (page - 1) * pageSize;

    const where: any = {
      status: 'APPROVED',
    };

    // Expiration is only enforced when the EXPIRE_AUTOMATIC flag is enabled
    if (await isFeatureEnabled('EXPIRE_AUTOMATIC')) {
      where.expiresAt = { gt: now };
    }

    if (city) {
      where.city = { contains: city, mode: 'insensitive' };
    }

    if (categoryId) {
      where.instrument = {
        categoryId,
      };
    }

    if (search) {
      // Buscar por cada palabra por separado para poder matchear direcciones
      // completas (ej: "Paola Calabria Italia") repartidas entre ciudad, zona y país.
      const searchTerms = search.trim().split(/\s+/).filter(Boolean);
      where.AND = searchTerms.map((term) => ({
        OR: [
          { instrument: { title: { contains: term, mode: 'insensitive' } } },
          { instrument: { description: { contains: term, mode: 'insensitive' } } },
          { instrument: { brand: { contains: term, mode: 'insensitive' } } },
          { city: { contains: term, mode: 'insensitive' } },
          { state: { contains: term, mode: 'insensitive' } },
          { areaText: { contains: term, mode: 'insensitive' } },
          { country: { contains: term, mode: 'insensitive' } },
        ],
      }));
    }

    // Obtener total de registros
    const total = await prisma.post.count({ where });

    const posts = await prisma.post.findMany({
      where,
      include: {
        instrument: {
          include: {
            category: true,
            photos: {
              orderBy: { order: 'asc' },
              take: 1,
            },
            locations: {
              where: { isPrimary: true },
              take: 1,
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize,
    });

    // Aplicar jitter a las coordenadas para proteger privacidad
    const postsWithJitter = posts.map((post) => {
      if (post.instrument.locations[0]) {
        const location = post.instrument.locations[0];
        const jittered = getPublicLatLng(location.lat, location.lng);
        return {
          ...post,
          instrument: {
            ...post.instrument,
            locations: [{
              ...location,
              lat: jittered.lat,
              lng: jittered.lng,
            }],
          },
        };
      }
      return post;
    });

    const totalPages = Math.ceil(total / pageSize);

    return NextResponse.json({
      data: postsWithJitter,
      pagination: {
        total,
        page,
        pageSize,
        totalPages,
      },
    });
  } catch (error) {
    console.error('Error fetching posts:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

// POST: Crear nuevo post
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const validated = createPostSchema.parse(body);

    // Verificar que el instrumento existe y pertenece al usuario
    const instrument = await prisma.instrument.findUnique({
      where: { id: validated.instrumentId },
      include: {
        locations: {
          where: { isPrimary: true },
          take: 1,
        },
      },
    });

    if (!instrument) {
      return NextResponse.json(
        { error: 'Instrument not found' },
        { status: 404 }
      );
    }

    if (instrument.ownerId !== session.user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Verificar que tiene al menos una ubicación
    if (instrument.locations.length === 0) {
      return NextResponse.json(
        { error: 'Instrument must have at least one location' },
        { status: 400 }
      );
    }

    // Usar la ubicación primaria si no se especifica ciudad
    const location = instrument.locations[0];
    const postCity = validated.city || location.city;
    const postState = validated.state ?? (location as any).state ?? null;
    const postCountry = validated.country ?? (location as any).country ?? null;
    const postAreaText = validated.areaText ?? location.areaText;

    // Calcular fecha de expiración (30 días)
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);

    const post = await prisma.post.create({
      data: {
        instrumentId: validated.instrumentId,
        ownerId: session.user.id,
        city: postCity,
        state: postState,
        country: postCountry,
        areaText: postAreaText,
        status: 'PENDING_APPROVAL',
        expiresAt,
      },
      include: {
        instrument: {
          include: {
            category: true,
            photos: {
              orderBy: { order: 'asc' },
              take: 1,
            },
          },
        },
      },
    });

    return NextResponse.json(post, { status: 201 });
  } catch (error) {
    if (error instanceof Error && error.name === 'ZodError') {
      return NextResponse.json(
        { error: 'Validation error', details: error },
        { status: 400 }
      );
    }
    console.error('Error creating post:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}


