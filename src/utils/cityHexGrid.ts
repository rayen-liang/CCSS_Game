import { Grid, defineHex, Orientation } from "honeycomb-grid";

const CityHex = defineHex({
  dimensions: { xRadius: 56, yRadius: 56 },
  orientation: Orientation.FLAT,
  origin: { x: 0, y: 0 },
});

export interface CityHexCoordinate {
  x: number;
  y: number;
}

export function createCityHexGrid(cells: CityHexCoordinate[]) {
  return new Grid(CityHex, cells.map(({ x, y }) => [x, y] as [number, number]));
}

export function getCityHexPosition(
  grid: ReturnType<typeof createCityHexGrid>,
  x: number,
  y: number,
  minX: number,
  minRow: number,
  padding: number
) {
  const hex = grid.getHex([x, y]);
  if (!hex) throw new Error(`Missing Word City hex at ${x},${y}`);
  return {
    left: padding + hex.x - minX * 84,
    top: padding + hex.y - minRow * 97,
  };
}
