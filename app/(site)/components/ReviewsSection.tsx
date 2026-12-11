import { UNITS } from "@/lib/data";
import { generateQrSvgDataUrl } from "@/lib/qr";
import QrPopover from "./QrPopover";

export default async function ReviewsSection() {
  const unitsWithQr = await Promise.all(
    Object.values(UNITS).map(async (unit) => ({
      unit,
      qrDataUrl: await generateQrSvgDataUrl(unit.reviewUrl, {
        width: 180,
        margin: 2,
      }),
    })),
  );

  return (
    <div className="pb-14 bg-white px-4 sm:px-6">
      <div className="flex flex-col sm:flex-row gap-3 justify-center items-center">
        {unitsWithQr.map(({ unit, qrDataUrl }) => (
          <QrPopover
            key={unit.id}
            url={unit.reviewUrl}
            alt={`Avaliações - ${unit.name}`}
            qrDataUrl={qrDataUrl}
          />
        ))}
      </div>
    </div>
  );
}
