import { mount } from "../dashboard-preview/Shell";
import Payroll from "@/app/(dashboard)/[orgId]/payroll/page";
import { Toaster } from "sonner";
mount(
  <>
    <Payroll />
    <Toaster />
  </>,
);
