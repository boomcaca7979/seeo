"use client";

// ===== R31 首页浏览事件（匿名免费审计漏斗起点）=====
// 仅客户端挂载后触发（真实页面加载/客户端导航），预取不执行 effect；
// 服务端按 (event, 匿名身份, view:<UTC 日>) 幂等去重，同一天同一访客只记一次；
// 已登录用户由服务端忽略（匿名漏斗只统计未登录访客）；不携带任何身份或输入。

import { useEffect, useRef } from "react";
import { recordClientAnonymousProductEvent } from "@/lib/analytics/product-client";

export default function HomeViewTracker({ locale }: { locale: string }) {
  const trackedRef = useRef(false);

  useEffect(() => {
    if (trackedRef.current) return;
    trackedRef.current = true;
    recordClientAnonymousProductEvent("homepage_viewed", {
      locale: locale === "zh" ? "zh" : "en",
    });
  }, [locale]);

  return null;
}
