import { mount } from "../dashboard-preview/Shell";
import TasksPage from "@/app/(dashboard)/[orgId]/tasks/page";
import { Toaster } from "sonner";
mount(
  <>
    <TasksPage />
    <Toaster />
  </>,
);
