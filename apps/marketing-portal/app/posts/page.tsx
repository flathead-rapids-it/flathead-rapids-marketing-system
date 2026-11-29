import Shell from '../../components/Shell';
import PostHistory from '../../components/PostHistory';

export const metadata = { title: 'Post history | Flathead Rapids Marketing' };

export default function PostsPage() {
  return (
    <Shell>
      <PostHistory />
    </Shell>
  );
}
