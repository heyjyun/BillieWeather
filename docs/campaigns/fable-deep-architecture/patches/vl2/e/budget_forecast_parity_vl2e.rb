require "bigdecimal"; require "bigdecimal/util"
def exact_round(r) # r Rational, half away from zero to 2 places -> Rational
  s = r * 100; m = (s.abs + Rational(1,2)).floor; (s < 0 ? -m : m) / 100r
end
mism = Hash.new(0); ex = {}
(-2000..2000).each do |spent|
  sd = BigDecimal(spent) / 100
  (1..30).each do |el|
    [28,30,31].each do |tot|
      next if el >= tot
      rails = (sd / el * tot).round(2)
      exact = exact_round(Rational(spent,100) / el * tot)
      if rails.to_r != exact then mism[:forecast]+=1; ex[:forecast] ||= [spent,el,tot,rails.to_s("F"),exact.to_f] end
    end
  end
end
(-500..500).each do |var|
  (1..400).each do |pl|
    rails = (BigDecimal(var)/100 / (BigDecimal(pl)/100) * 100).round(2)
    exact = exact_round(Rational(var,pl)*100)
    if rails.to_r != exact then mism[:pct]+=1; ex[:pct] ||= [var,pl,rails.to_s("F"),exact.to_f] end
  end
end
(1..7).each do |n| (-300..300).step(1).each_slice(n).each do |sl|
  rails = (sl.map{|x| BigDecimal(x)/100}.sum / sl.size).round(2)
  exact = exact_round(Rational(sl.sum,100)/sl.size)
  if rails.to_r != exact then mism[:avg]+=1; ex[:avg] ||= [sl,rails.to_s("F")] end
end end
p mism, ex
pos=0;neg=0;samples=[]
(-2000..2000).each do |spent| sd=BigDecimal(spent)/100; (1..30).each do |el| [28,30,31].each do |tot| next if el>=tot
 r=(sd/el*tot).round(2); e=exact_round(Rational(spent,100)/el*tot); next if r.to_r==e
 spent<0 ? neg+=1 : (pos+=1; samples << [spent,el,tot,(sd/el).to_s, r.to_s("F"), e.to_f] if samples.size<3) end end end
p pos: pos, neg: neg, samples: samples
p (BigDecimal("-19.99")/12).to_s, (BigDecimal("1.01")/12).to_s
