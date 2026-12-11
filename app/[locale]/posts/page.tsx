import { getTranslations } from 'next-intl/server';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { PostList } from '@/components/posts/PostList';
import { isFeatureEnabled } from '@/lib/feature-flags';

export const dynamic = 'force-dynamic';

export default async function PostsPage() {
  const tPosts = await getTranslations('posts');
  const expirationEnabled = await isFeatureEnabled('EXPIRE_AUTOMATIC');

  return (
    <div className="container py-4">
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>{tPosts('title')}</CardTitle>
          <CardDescription>{tPosts('description')}</CardDescription>
        </CardHeader>
      </Card>
      <PostList expirationEnabled={expirationEnabled} />
    </div>
  );
}
