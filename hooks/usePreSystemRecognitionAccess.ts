import { PERMISSIONS } from "@/convex/utils/permissions";
import { usePermissions } from "@/hooks/use-permissions";

/**
 * SCRUM-997: what the viewer may see and do on the "sales before the system started" screen. This only decides which
 * queries are worth asking and which controls to show; every backend function re-checks its own authority.
 * - canRead: the preview and the status need what the income statement needs for its cost rows (view finance and view
 *   cost price).
 * - canManage: request, dismiss, approve and the undo pair need finance management.
 */
export function usePreSystemRecognitionAccess(): { canRead: boolean; canManage: boolean; loading: boolean } {
  const { isOwner, hasPermission, isLoading } = usePermissions();
  return {
    canRead: isOwner || (hasPermission(PERMISSIONS.VIEW_FINANCE) && hasPermission(PERMISSIONS.VIEW_COST_PRICE)),
    canManage: isOwner || hasPermission(PERMISSIONS.MANAGE_FINANCE),
    loading: isLoading,
  };
}
