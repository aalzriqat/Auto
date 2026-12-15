import { Skeleton } from "@/components/ui/skeleton";
export default function Loading() {
  return (
    <div aria-busy="true" className="space-y-4">
      <Skeleton className="h-10 w-48" />
      <Skeleton className="h-24 rounded-2xl" />
      <div className="space-y-3 rounded-2xl border bg-card p-4">
        {[1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-16" />
        ))}
      </div>
    </div>
  );
}
