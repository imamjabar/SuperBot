import { Laptop } from "lucide-react";
import { cn } from "@/lib/cn";
import { placeColor, placeColorFill } from "@/lib/place-look";
import { placeInitials, type RailPlace } from "@/lib/places";

const TILE = 24;
const tileRadius = (size: number) => Math.round(size * 0.3);

type MarkedPlace = Pick<RailPlace, "kind" | "name"> & { color?: string | null };

export function PlaceMark({ place, size = TILE }: { place: MarkedPlace; size?: number }) {
  const color = placeColor(place.color);
  return <span aria-hidden="true"
    className={cn("grid shrink-0 place-items-center font-semibold leading-none", color ? "text-white" : "bg-card text-ink")}
    style={{ width: size, height: size, borderRadius: tileRadius(size), fontSize: Math.round(size * 0.4), ...(color ? { background: placeColorFill(color) } : {}) }}>
    {place.kind === "computer" ? <Laptop size={Math.round(size * 0.46)} strokeWidth={1.75} /> : placeInitials(place.name)}
  </span>;
}
