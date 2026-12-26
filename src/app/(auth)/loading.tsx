import { Skeleton } from "@/components/ui";

/**
 * The root `src/app/loading.tsx` was removed because its streaming shell
 * committed a 200 before `/share` could `notFound()`, turning the share 404 into a 200
 * (caught by e2e/share.spec.ts). This scoped boundary keeps a loading state on the auth
 * group only; auth pages never rely on `notFound()` status codes.
 */
export default function AuthLoading() {
  return (
    <div className="bg-bg flex min-h-dvh items-center justify-center px-6">
      <Skeleton lines={3} className="max-w-sm" />
    </div>
  );
}
