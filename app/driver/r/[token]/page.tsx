import { notFound } from "next/navigation";
import { loadOptions } from "@/src/lib/config";
import { DeliveryRouteService } from "@/src/lib/delivery-routes/service";
import { ctx } from "@/src/lib/server";
import { DriverClient } from "./DriverClient";

export const dynamic = "force-dynamic";

export default async function DriverRoutePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const { db } = await ctx();
  const options = loadOptions();
  const route = await new DeliveryRouteService(db, options.timeSlots).getDriverRoute(token);
  if (!route) notFound();
  return <DriverClient initial={route} token={token} timeSlots={options.timeSlots} />;
}
