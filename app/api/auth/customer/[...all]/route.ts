import { handleCustomerAuthRequest } from "@/modules/identity/commands";

export async function GET(request: Request): Promise<Response> {
  return handleCustomerAuthRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCustomerAuthRequest(request);
}
