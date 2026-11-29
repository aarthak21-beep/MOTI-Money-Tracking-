                <td className="whitespace-nowrap px-3 py-3 font-semibold text-white">
                  {stock.symbol}
                </td>

                <td className="whitespace-nowrap px-3 py-3 text-gray-200">
                  {stock.week}
                </td>

                <td className="whitespace-nowrap px-3 py-3 text-gray-100">
                  {fmt(stock.weeklyOpen)}
                </td>

                <td className="whitespace-nowrap px-3 py-3 text-gray-100">
                  {fmt(stock.weeklyHigh)}
                </td>

                <td className="whitespace-nowrap px-3 py-3 text-gray-100">
                  {fmt(stock.weeklyLow)}
                </td>

                <td className="whitespace-nowrap px-3 py-3 font-medium text-white">
                  {fmt(stock.close)}
                </td>

                <td
                  className={`whitespace-nowrap px-3 py-3 font-semibold ${
                    (stock.weeklyChange ?? 0) >= 0
                      ? 'text-green-400'
                      : 'text-red-400'
                  }`}
                >
                  {pct(stock.weeklyChange)}
                </td>

                <td className="whitespace-nowrap px-3 py-3">
                  <span
                    className={`inline-flex rounded-full px-3 py-1 text-xs font-bold ${candleClass(
                      stock.weeklyCandle
                    )}`}
                  >
                    {stock.weeklyCandle}
                  </span>
                </td>

                <td className="whitespace-nowrap px-3 py-3 font-medium text-gray-100">
                  {stock.breakout ? 'Yes' : 'No'}
                </td>

                <td className="whitespace-nowrap px-3 py-3 text-gray-100">
                  {stock.volumeRatio === undefined
                    ? '—'
                    : stock.volumeRatio.toFixed(2) + 'x'}
                </td>

                <td className="whitespace-nowrap px-3 py-3 font-medium text-gray-100">
                  {stock.deliveryPct === undefined
                    ? '—'
                    : stock.deliveryPct.toFixed(1) + '%'}
                </td>

                <td className="whitespace-nowrap px-3 py-3">
                  <span
                    className={`rounded-full px-2 py-1 text-xs font-bold ${
                      stock.status === 'STRONG'
                        ? 'bg-green-100 text-green-900'
                        : stock.status === 'WATCH'
                          ? 'bg-yellow-100 text-yellow-900'
                          : 'bg-red-100 text-red-900'
                    }`}
                  >
                    {stock.status}
                  </span>
                </td>
              </tr>
            ))}

            {!loading && filteredStocks.length === 0 && (
              <tr>
                <td
                  colSpan={12}
                  className="px-4 py-10 text-center text-gray-300"
                >
                  No weekly stocks found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-300">
        <span>
          <Info size={13} className="mr-1 inline" />
          SPINNING TOP DOJI = body 10% or less, with both upper and lower wicks at least 10% of the weekly range.
        </span>

        <span>
          {updated ? `Last refreshed: ${updated}` : ''}
        </span>
      </div>
    </div>
  );
};

export default WeeklyStrongStocksView;
