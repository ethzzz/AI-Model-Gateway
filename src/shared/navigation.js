export const views = {
  overview: ["网关概览", "集中配置供应商、管理模型别名和项目权限。", "home"],
  providers: ["供应商", "管理上游地址和供应商 API Key，并读取可用模型。", "provider"],
  routes: ["模型路由", "项目使用固定的模型别名。编辑一条路由即可切换它的供应商和真实模型。", "route"],
  projects: ["项目密钥", "为每个项目分配独立密钥和可访问的模型别名。", "key"],
  playground: ["调试台", "按项目授权范围测试对话、流式输出和接口参数。", "test"],
  activity: ["调用记录", "查看最近 100 次转发的供应商、状态、耗时和上游返回的 Token 用量。", "log"],
};

export function readView() {
  const requested = location.hash.slice(1);
  return Object.hasOwn(views, requested) ? requested : "overview";
}
