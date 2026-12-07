/** 경로 컨텍스트가 없는 주유소 상세 조회 오케스트레이션. */

import type { Fuel, RefuelPoint } from "@/domain/types";
import { FUEL_TO_PRODCD } from "@/infra/opinet/mapper";
import {
  findRefuelPointRowById,
  fromRefuelPointRow,
  type RefuelPointRow,
} from "@/infra/db/repositories";

export interface StationDetailResult {
  station: RefuelPoint;
  price: number | null;
  priceUpdatedAt: string | null;
}

function csvPriceFor(row: RefuelPointRow, fuel: Fuel): number | null {
  switch (fuel) {
    case "GASOLINE":
      return row.priceGasoline;
    case "DIESEL":
      return row.priceDiesel;
    case "LPG":
      return row.priceLpg;
  }
}

export async function getStationDetail(
  id: string,
  fuel: Fuel,
): Promise<StationDetailResult | undefined> {
  const row = await findRefuelPointRowById(id);
  if (!row) return undefined;

  const station = fromRefuelPointRow(row);
  const csvPrice = csvPriceFor(row, fuel);
  let price = csvPrice;
  let priceUpdatedAt = csvPrice != null && row.pricedOn
    ? `${row.pricedOn}T00:00:00.000Z`
    : null;

  if (price == null && row.lastPrice != null && row.lastPriceProd === FUEL_TO_PRODCD[fuel]) {
    price = row.lastPrice;
    priceUpdatedAt = row.priceTradedAt ? row.priceTradedAt.toISOString() : null;
  }

  return { station, price, priceUpdatedAt };
}
