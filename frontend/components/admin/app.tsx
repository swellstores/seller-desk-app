"use client";

import type { ComponentType } from "react";
import { useAddress } from "./lib";
import { Empty, Frame } from "./ui";
import Applications from "./applications";
import Disputes from "./disputes";
import Listings from "./listings";
import Order from "./order";
import Orders from "./orders";
import Overview from "./overview";
import Payments from "./payments";
import Refunds from "./refunds";
import Seller from "./seller";
import Sellers from "./sellers";

const PAGES: Record<string, ComponentType> = { applications: Applications, listings: Listings, sellers: Sellers, orders: Orders, payments: Payments, refunds: Refunds, disputes: Disputes };
const ONE: Record<string, ComponentType<{ id: string }>> = { sellers: Seller, orders: Order };

export default function App() {
  const { path } = useAddress();
  const [section, id] = path.split("/").filter(Boolean);
  const Page = section ? PAGES[section] : Overview;
  const One = section && id ? ONE[section] : undefined;
  return <Frame>{One && id ? <One key={id} id={id} /> : Page && !id ? <Page key={section} /> : <Empty title="This page doesn’t exist">Choose one of the tabs above.</Empty>}</Frame>;
}
