import { after } from "next/server";
import { sellerRoute } from "@/lib/seller-area";
import { finishAfterAnswer } from "../../../../../../functions/lib/lock";

finishAfterAnswer(after);

// Everything the seller area asks for: /.swell/apps/seller_desk/seller/<path> on the storefront
export const GET = sellerRoute;
export const POST = sellerRoute;
