// Egern 模块配置 — 经 /conf/weatherkit-proxy.yaml 下发。
export default `# Date: __DATE__
name: 'WeatherKit-Proxy'
description: |-
  基于 Apache-2.0 许可的 NSRingo/WeatherKit 上游实现进行适配，与 Apple Inc. 无官方关联。支持自行部署至 Cloudflare Workers / Vercel。
  1.天气响应代理与兼容处理
  2.按配置替换空气质量数据
  3.按配置补充下一小时降水数据
  4.按配置融合天气数据
  5.按配置补全天气预警摘要与详情
author: meme
homepage: https://github.com/meme-lau/weatherkit-proxy
icon: https://raw.githubusercontent.com/meme-lau/weatherkit-proxy/main/assets/weatherkit-proxy.svg
dns: {}
rules:
- and:
    match:
    - domain_suffix:
        match: weatherkit.apple.com
    - protocol:
        match: QUIC
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr:
        match: 139.178.128.0/18
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr:
        match: 144.178.0.0/19
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr:
        match: 144.178.36.0/22
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr:
        match: 144.178.48.0/20
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr:
        match: 17.0.0.0/8
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr:
        match: 192.35.50.0/24
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr:
        match: 198.183.17.0/24
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr:
        match: 205.180.175.0/24
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr6:
        match: 2403:300::/32
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr6:
        match: 2620:149::/32
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr6:
        match: 2a01:b740::/32
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr:
        match: 63.92.224.0/19
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - ip_cidr:
        match: 65.199.22.0/23
        no_resolve: true
    - protocol:
        match: UDP
    - dest_port:
        match: 443
    policy: REJECT-NO-DROP
- and:
    match:
    - or:
        match:
        - asn:
            match: '714'
            no_resolve: true
        - asn:
            match: '6185'
            no_resolve: true
    - protocol:
        match: QUIC
    - not:
        match:
          domain:
            match: mask-api.icloud.com
    policy: REJECT-DROP
- domain_suffix:
    match: weatherkit.apple.com
    policy: DIRECT
- domain_suffix:
    match: __DOMAIN__
    policy: __DOMAIN_POLICY__
- domain:
    match: weather-analytics-events.apple.com
    policy: REJECT-DROP
- domain_suffix:
    match: tthr.apple.com
    policy: REJECT-DROP
- domain:
    match: tether.edge.apple
    policy: REJECT-DROP
url_rewrites:
- match: ^https?://weatherkit.apple.com/api/v1/availability/
  location: https://__PLAIN_HOST__/api/v1/availability/
  status_code: 307
# __AIR_QUALITY_SCALE_PROXY_START__
- match: ^https?://weatherkit.apple.com/api/v1/airQualityScale/
  location: https://__PLAIN_HOST__/api/v1/airQualityScale/
  status_code: 307
# __AIR_QUALITY_SCALE_PROXY_END__
- match: ^https?://weatherkit.apple.com/api/v2/weather/
  location: https://__HOST__/api/v2/weather/
  status_code: 307
- match: ^https?:\\/\\/weatherkit\\.apple\\.com\\/api\\/v3\\/weather\\/
  location: https://__HOST__/api/v3/weather/
  status_code: 307
- match: ^https?://weatherkit.apple.com/api/v1/weatherAlerts\\?([^#]*&ids=[^&#]*-[0-9]{9}(?:&[^#]*)?)$
  location: https://__HOST__/api/v1/weatherAlerts?$1
  status_code: 307
mitm:
  hostnames:
    includes:
    - weatherkit.apple.com
`;
