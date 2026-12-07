// Stash 覆写配置 — 经 /conf/weatherkit-proxy.stoverride 下发。
export default `name: "WeatherKit-Proxy"
desc: |-
  基于 Apache-2.0 许可的 NSRingo/WeatherKit 上游实现进行适配，与 Apple Inc. 无官方关联。支持自行部署至 Cloudflare Workers / Vercel。
  1.天气响应代理与兼容处理
  2.按配置替换空气质量数据
  3.按配置补充下一小时降水数据
  4.按配置融合天气数据
  5.按配置补全天气预警摘要与详情
author: |-
  meme[https://github.com/meme]
homepage: "https://github.com/meme-lau/weatherkit-proxy"
icon: "https://raw.githubusercontent.com/meme-lau/weatherkit-proxy/main/assets/weatherkit-proxy.svg"
date: "__DATE__"

rules:
- AND,((DOMAIN-SUFFIX,weatherkit.apple.com),(PROTOCOL,QUIC),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR,139.178.128.0/18,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR,144.178.0.0/19,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR,144.178.36.0/22,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR,144.178.48.0/20,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR,17.0.0.0/8,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR,192.35.50.0/24,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR,198.183.17.0/24,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR,205.180.175.0/24,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR6,2403:300::/32,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR6,2620:149::/32,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR6,2a01:b740::/32,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR,63.92.224.0/19,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((IP-CIDR,65.199.22.0/23,no-resolve),(PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP
- AND,((OR,((IP-ASN,714,no-resolve),(IP-ASN,6185,no-resolve))),(PROTOCOL,QUIC),(NOT,((DOMAIN,mask-api.icloud.com)))),REJECT-DROP
- DOMAIN-SUFFIX,weatherkit.apple.com,DIRECT
- DOMAIN-SUFFIX,__DOMAIN__,__DOMAIN_POLICY__
- DOMAIN,weather-analytics-events.apple.com,REJECT-DROP
- DOMAIN-SUFFIX,tthr.apple.com,REJECT-DROP
- DOMAIN,tether.edge.apple,REJECT-DROP

http:
  mitm:
  - "weatherkit.apple.com"
  url-rewrite:
  - ^https?:\\/\\/weatherkit\\.apple\\.com\\/api\\/v1\\/availability\\/ https://__PLAIN_HOST__/api/v1/availability/ transparent
# __AIR_QUALITY_SCALE_PROXY_START__
  - ^https?:\\/\\/weatherkit\\.apple\\.com\\/api\\/v1\\/airQualityScale\\/ https://__PLAIN_HOST__/api/v1/airQualityScale/ transparent
# __AIR_QUALITY_SCALE_PROXY_END__
  - ^https?:\\/\\/weatherkit\\.apple\\.com\\/api\\/v2\\/weather\\/ https://__HOST__/api/v2/weather/ transparent
  - ^https?:\\/\\/weatherkit\\.apple\\.com\\/api\\/v3\\/weather\\/ https://__HOST__/api/v3/weather/ transparent
  - ^https?:\\/\\/weatherkit\\.apple\\.com\\/api\\/v1\\/weatherAlerts\\?([^#]*&ids=[^&#]*-[0-9]{9}(?:&[^#]*)?)$ https://__HOST__/api/v1/weatherAlerts?$1 transparent`;
