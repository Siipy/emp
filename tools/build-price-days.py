#!/usr/bin/env python3
"""Builds who-sets-the-price/days.json: what made Britain's power each day, and what it sold for.

Needs two public files, downloaded first:

1. Generation, every half hour: NESO, "Historic generation mix and carbon intensity" (df_fuel_ckan.csv)
   https://www.neso.energy/data-portal/historic-generation-mix
2. Day-ahead price, every hour: Low Carbon Contracts Company, "IMRP actuals" (CSV)
   https://dp.lowcarboncontracts.uk/dataset/imrp-actuals

   python3 tools/build-price-days.py df_fuel_ckan.csv imrp.csv 2025-01-01 2026-12-23

Everything is worked out on the UK clock. Each list in the output has one number per day:
  price                              average of the day's hourly prices, in tenths of a pound per MWh
  solar, wind, nuclear, other, gas   average output, in tenths of a gigawatt
  market                             all power made that day times the price in the hour it was made, in units of £10,000
  clean                              the solar, wind and nuclear part of that
"""
import csv
import datetime as dt
import json
import sys
from collections import defaultdict
from pathlib import Path
from zoneinfo import ZoneInfo

UK, UTC = ZoneInfo("Europe/London"), dt.timezone.utc
PLANTS = {
    "solar": ["SOLAR"],
    "wind": ["WIND", "WIND_EMB"],  # big wind farms, and the small ones on local networks
    "nuclear": ["NUCLEAR"],
    "other": ["IMPORTS", "BIOMASS", "HYDRO", "OTHER", "STORAGE", "COAL"],
    "gas": ["GAS"],
}
CLEAN = ("solar", "wind", "nuclear")


def generation(path, first, last):
    """{day: [half hour, ...]}, each half hour a dict of gigawatts, in order."""
    days = defaultdict(list)
    early = (first - dt.timedelta(days=1)).isoformat()
    with open(path, encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            if row["DATETIME"] < early:
                continue
            day = dt.datetime.fromisoformat(row["DATETIME"]).replace(tzinfo=UTC).astimezone(UK).date()
            if first <= day <= last:
                days[day].append({p: sum(float(row[c] or 0) for c in cols) / 1000 for p, cols in PLANTS.items()})
    return days


def prices(path, first, last):
    """{day: [£ per MWh, hour by hour]}"""
    days = defaultdict(dict)
    with open(path, encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            day = dt.date.fromisoformat(row["IMRP_Date"][:10])
            if first <= day <= last:
                days[day][int(row["Settlement_Period"])] = float(row["IMRP_Amount"])
    return {d: [v for _, v in sorted(h.items())] for d, h in days.items()}


def main(mix_file, price_file, first, last):
    first, last = dt.date.fromisoformat(first), dt.date.fromisoformat(last)
    mix, price = generation(mix_file, first, last), prices(price_file, first, last)
    out = {"from": first.isoformat(), "to": last.isoformat()}
    for k in ("price", *PLANTS, "market", "clean"):
        out[k] = []
    day = first
    while day <= last:
        halves, hours = mix.get(day, []), price.get(day, [])
        if len(halves) < 46 or len(hours) < 23:
            sys.exit(f"{day}: {len(halves)} half hours of generation and {len(hours)} prices. One of the files has a gap.")
        market = clean = 0
        for i, h in enumerate(halves):
            p = hours[min(i // 2, len(hours) - 1)]
            market += sum(h.values()) * p / 2  # GW for half an hour, at £ per MWh, is thousands of pounds
            clean += sum(h[k] for k in CLEAN) * p / 2
        out["price"].append(round(sum(hours) / len(hours) * 10))
        for k in PLANTS:
            out[k].append(round(sum(h[k] for h in halves) / len(halves) * 10))
        out["market"].append(round(market / 10))
        out["clean"].append(round(clean / 10))
        day += dt.timedelta(days=1)

    here = Path(__file__).resolve().parent.parent / "who-sets-the-price" / "days.json"
    here.write_text("{\n" + ",\n".join(f"{json.dumps(k)}: {json.dumps(v, separators=(',', ':'))}" for k, v in out.items()) + "\n}\n", encoding="utf-8")
    print(f"{len(out['price'])} days in {here.name}, {here.stat().st_size // 1024} KB")


if __name__ == "__main__":
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    main(*sys.argv[1:])
