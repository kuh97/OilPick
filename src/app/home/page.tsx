"use client";

/**
 * 홈 (F1) — 경로 입력. PRODUCT.md §5.1, ARCHITECTURE.md §10 Phase 9.
 */

import { useLayoutEffect, useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowUpDown,
  ChevronRight,
  CircleSmall,
  History as HistoryIcon,
  MapPin,
  MapPinned,
  Road,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { HelpDrawer } from "@/components/help-drawer";
import { Switch } from "@/components/ui/switch";
import { PlaceAutocompleteInput } from "@/components/place-autocomplete";
import { FuelSelect } from "@/components/fuel-select";
import { HomeMap, type HomeMapField } from "@/components/home-map";
import { CalcAssumptions } from "@/components/result/calc-assumptions";
import { reverseGeocode } from "@/lib/api/reverseGeocode";
import { useSearchStore } from "@/store/search-store";
import { wgs84 } from "@/domain/types";
import { wgs84ToProjected, distanceM } from "@/domain/geo";
import { MIN_OD_GAP } from "@/domain/params";
import type { WirePoint } from "@/contracts/api-types";

function gapMeters(a: WirePoint, b: WirePoint): number {
  return distanceM(
    wgs84ToProjected(wgs84(a.lat, a.lng)),
    wgs84ToProjected(wgs84(b.lat, b.lng)),
  );
}

export default function HomePage() {
  const router = useRouter();
  const origin = useSearchStore((s) => s.origin);
  const destination = useSearchStore((s) => s.destination);
  const fuel = useSearchStore((s) => s.fuel);
  const vehicle = useSearchStore((s) => s.vehicle);
  const avoidHighway = useSearchStore((s) => s.avoidHighway);
  const recentSearches = useSearchStore((s) => s.recentSearches);
  const setOrigin = useSearchStore((s) => s.setOrigin);
  const setDestination = useSearchStore((s) => s.setDestination);
  const setFuel = useSearchStore((s) => s.setFuel);
  const setVehicle = useSearchStore((s) => s.setVehicle);
  const setAvoidHighway = useSearchStore((s) => s.setAvoidHighway);
  const clearRoute = useSearchStore((s) => s.clearRoute);

  // 결과 화면에서 홈으로 이동할 때는 홈이 마운트된 뒤 휘발성 경로를 비운다.
  // 결과 페이지의 Link 클릭 시 먼저 비우면 결과 페이지가 잠깐 "검색 컨텍스트 없음"
  // 상태로 다시 렌더링되는 문제가 생긴다.
  useLayoutEffect(() => {
    clearRoute();
  }, [clearRoute]);

  const [activeField, setActiveField] = useState<HomeMapField>("origin");
  const [isLocatingOrigin, setIsLocatingOrigin] = useState(false);
  const [isCurrentLocationDisabled, setIsCurrentLocationDisabled] =
    useState(false);

  const tooClose = useMemo(
    () =>
      origin && destination
        ? gapMeters(origin, destination) < MIN_OD_GAP
        : false,
    [origin, destination],
  );
  const canSearch = origin != null && destination != null && !tooClose;

  function swapOriginDestination() {
    setOrigin(destination);
    setDestination(origin);
  }

  function useCurrentLocationAsOrigin() {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setIsCurrentLocationDisabled(true);
      return;
    }

    setIsLocatingOrigin(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const point = {
          lat: coords.latitude,
          lng: coords.longitude,
          name: "현재 위치",
        };
        setOrigin(point);
        setActiveField("destination");
        setIsLocatingOrigin(false);

        void reverseGeocode(wgs84(point.lat, point.lng)).then((address) => {
          if (!address) return;
          // 주소 응답이 늦게 도착해 사용자가 새 출발지를 고른 뒤 덮어쓰지 않도록
          // 같은 좌표를 아직 출발지로 보고 있을 때만 이름을 교체한다.
          const currentOrigin = useSearchStore.getState().origin;
          if (
            currentOrigin?.lat !== point.lat ||
            currentOrigin?.lng !== point.lng
          ) {
            return;
          }
          setOrigin({ ...point, name: address });
        });
      },
      () => {
        // 권한 거부·타임아웃은 모달 없이 텍스트 입력으로 유도한다 (PRODUCT.md §5.1).
        setIsLocatingOrigin(false);
        setIsCurrentLocationDisabled(true);
      },
      { timeout: 5_000 },
    );
  }

  function handleMapPick(field: HomeMapField, point: WirePoint) {
    if (field === "origin") setOrigin(point);
    else setDestination(point);
  }

  function handleSearch() {
    if (!canSearch || !origin || !destination) return;
    useSearchStore.getState().addRecentSearch({ origin, destination, fuel });
    useSearchStore.getState().setDetourIntent(null);
    router.push("/result");
  }

  function applyRecent(entry: (typeof recentSearches)[number]) {
    setOrigin(entry.origin);
    setDestination(entry.destination);
    setFuel(entry.fuel);
  }

  return (
    <main className="oilpick-page mx-auto flex w-full max-w-md flex-1 flex-col gap-2 px-4 pb-14 pt-7 md:max-w-6xl md:gap-8 md:px-8 md:py-10">
      <div className="flex items-center justify-between gap-4">
        <h1 className="flex items-center gap-2">
          <Image src="/icon.svg" width={32} height={32} alt="" aria-hidden />
          {/* eslint-disable-next-line @next/next/no-img-element -- 벡터 워드마크, next/image svg 최적화 미지원 */}
          <img
            src="/brand/wordmark.svg"
            width={290}
            height={116}
            alt="오일픽"
            className="h-6 w-auto"
          />
        </h1>
        <HelpDrawer feedbackSource="HOME" />
      </div>
      <div className="max-w-2xl space-y-2">
        <h2 className="text-2xl font-bold tracking-tight text-text-strong md:text-3xl">
          출발지와 목적지만 입력하세요
        </h2>
        <p className="text-sm leading-6 text-text-body md:text-base">
          가는 길에 있는 주유소부터, 조금 돌아가도 괜찮은 곳까지 찾아드려요.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-[minmax(320px,380px)_minmax(0,1fr)] md:items-start md:gap-6">
        <div className="order-last flex flex-col gap-3 md:order-none">
          <section className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4 shadow-route-sm md:p-5">
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-[minmax(0,1fr)_2.5rem] gap-1">
                <div className="relative flex h-min flex-col overflow-visible rounded-card border border-input bg-surface">
                  <span
                    aria-hidden
                    className="pointer-events-none absolute left-5 top-[47%] z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1"
                  >
                    <span className="h-1 w-0.5 rounded-full bg-route-blue" />
                    <span className="h-1 w-0.5 rounded-full bg-route-blue" />
                    <span className="h-1 w-0.5 rounded-full bg-route-blue" />
                    <span className="h-1 w-0.5 rounded-full bg-route-blue" />
                  </span>
                  <PlaceAutocompleteInput
                    label="출발지"
                    placeholder="출발지 입력"
                    value={origin}
                    onChange={setOrigin}
                    onFocus={() => setActiveField("origin")}
                    onUseCurrentLocation={useCurrentLocationAsOrigin}
                    isLocating={isLocatingOrigin}
                    isCurrentLocationDisabled={isCurrentLocationDisabled}
                    leadingIcon={
                      <CircleSmall
                        className="size-4"
                        strokeWidth={2}
                        aria-hidden
                      />
                    }
                    bare
                    barePosition="top"
                  />
                  <div className="border-t border-border" />
                  <PlaceAutocompleteInput
                    label="목적지"
                    placeholder="목적지 입력"
                    value={destination}
                    onChange={setDestination}
                    onFocus={() => setActiveField("destination")}
                    leadingIcon={
                      <MapPin className="size-4" strokeWidth={2} aria-hidden />
                    }
                    bare
                    barePosition="bottom"
                  />
                </div>

                <div className="flex items-center justify-center">
                  <button
                    type="button"
                    aria-label="출발지와 목적지 바꾸기"
                    onClick={swapOriginDestination}
                    className="flex size-10 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-route-sky hover:text-route-strong active:scale-95"
                  >
                    <ArrowUpDown className="size-4" />
                  </button>
                </div>
              </div>

              {tooClose && (
                <p className="text-xs text-destructive">
                  출발지와 목적지가 너무 가까워요. 다른 장소를 선택해주세요.
                </p>
              )}

              <FuelSelect value={fuel} onChange={setFuel} />

              <div className="flex flex-col gap-0.5">
                <CalcAssumptions
                  compact
                  embedded
                  embeddedDivider={false}
                  embeddedInset={false}
                  referencePrice={null}
                  refPriceSource={null}
                  vehicle={vehicle}
                  onChangeVehicle={setVehicle}
                />

                <label className="flex items-center justify-between gap-3 px-0 text-xs text-muted-foreground">
                  <span className="flex min-w-0 items-center">
                    <span className="flex size-8 shrink-0 items-center justify-center">
                      <Road
                        className="size-3.5 text-muted-foreground"
                        aria-hidden
                      />
                    </span>
                    <span className="min-w-0">
                      고속도로·자동차전용도로 제외
                    </span>
                  </span>
                  <Switch
                    checked={avoidHighway}
                    onCheckedChange={setAvoidHighway}
                  />
                </label>
              </div>
            </div>

            <Button
              type="button"
              size="xl"
              className="w-full"
              disabled={!canSearch}
              onClick={handleSearch}
            >
              찾기
            </Button>
          </section>

          <Link
            href="/nearby"
            className="flex min-h-14 items-center justify-between gap-3 rounded-card border border-route-sky bg-surface px-4 py-3 text-left shadow-route-sm transition-colors hover:bg-route-sky active:scale-[0.99]"
          >
            <span className="flex min-w-0 items-start gap-2.5">
              <MapPinned
                className="mt-0.5 size-4 shrink-0 text-route-blue"
                aria-hidden
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">
                  현재 위치 주변 주유소 찾기
                </span>
                <span className="text-xs text-muted-foreground">
                  지금 있는 곳을 기준으로 가까운 주유소를 찾아요.
                </span>
              </span>
            </span>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
          </Link>

          {recentSearches.length > 0 && (
            <section
              aria-label="최근 검색"
              className="min-w-0 max-w-full overflow-hidden rounded-card border border-border bg-surface shadow-route-sm"
            >
              <ul className="min-w-0 divide-y divide-border">
                {recentSearches.map((entry, i) => (
                  <li
                    key={`${entry.origin.lat}-${entry.destination.lat}-${i}`}
                    className="min-w-0"
                  >
                    <button
                      type="button"
                      className="flex min-w-0 max-w-full w-full items-center gap-3 px-4 py-3 text-left text-sm transition-colors hover:bg-route-sky active:bg-route-sky"
                      onClick={() => applyRecent(entry)}
                    >
                      <HistoryIcon
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                      <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
                        {entry.origin.name ?? "출발지"} →{" "}
                        {entry.destination.name ?? "목적지"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <section
          aria-label="경로 지도"
          className="order-first rounded-card border border-border bg-surface p-3 shadow-route-sm md:order-none md:sticky md:top-6"
        >
          <HomeMap
            origin={origin}
            destination={destination}
            activeField={activeField}
            onPick={handleMapPick}
            className="h-48 md:h-[630px] md:max-h-[630px]"
          />
        </section>
      </div>
    </main>
  );
}
