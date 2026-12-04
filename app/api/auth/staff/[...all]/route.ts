import { handleStaffAuthRequest } from "@/modules/identity/commands";

export async function GET(request: Request): Promise<Response> {
  return handleStaffAuthRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleStaffAuthRequest(request);
}
