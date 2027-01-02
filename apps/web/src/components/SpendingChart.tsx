import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatPaise } from '../lib/money';

export interface SpendingChartRow {
  categoryId: string;
  name: string;
  spentPaise: number;
  color: string;
}

/** The only user of the chart library, so it is loaded after Home's numbers. */
export function SpendingChart({ type, data, activeId }: { type: 'donut' | 'bar'; data: SpendingChartRow[]; activeId: string | null }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      {type === 'donut' ? (
        <PieChart>
          <Pie
            data={data}
            dataKey="spentPaise"
            nameKey="name"
            innerRadius={56}
            outerRadius={88}
            paddingAngle={2}
            isAnimationActive={false}
          >
            {data.map((entry) => (
              <Cell
                key={entry.categoryId}
                fill={entry.color}
                stroke="transparent"
                opacity={
                  activeId === null || activeId === entry.categoryId ? 1 : 0.45
                }
              />
            ))}
          </Pie>
          <Tooltip
            formatter={(val) => formatPaise(Number(val ?? 0))}
            contentStyle={{
              borderRadius: '8px',
              borderColor: '#C7CBDB',
              backgroundColor: '#20294C',
              color: '#FFFFFF',
              fontSize: '12px',
            }}
            itemStyle={{ color: '#FFFFFF' }}
          />
        </PieChart>
      ) : (
        <BarChart
          data={data.slice(0, 6)}
          layout="vertical"
          margin={{ left: 8, right: 16 }}
        >
          <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#C7CBDB" opacity={0.45} />
          <XAxis type="number" hide />
          <YAxis
            type="category"
            dataKey="name"
            width={104}
            tick={{ fontSize: 11, fill: '#676B89' }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            formatter={(val) => formatPaise(Number(val ?? 0))}
            contentStyle={{
              borderRadius: '8px',
              borderColor: '#C7CBDB',
              backgroundColor: '#20294C',
              color: '#FFFFFF',
              fontSize: '12px',
            }}
            itemStyle={{ color: '#FFFFFF' }}
          />
          <Bar dataKey="spentPaise" radius={[0, 6, 6, 0]} isAnimationActive={false}>
            {data.slice(0, 6).map((entry) => (
              <Cell key={entry.categoryId} fill={entry.color} />
            ))}
          </Bar>
        </BarChart>
      )}
    </ResponsiveContainer>
  );
}
