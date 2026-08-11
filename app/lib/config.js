// Whether active listings count toward the core ARV calculation.
//
// false (default) = sold comps only. This is standard appraisal practice:
//   active listings are asking prices, not transactions, so they describe
//   what sellers hope for rather than what buyers paid. Active listings are
//   still fetched and displayed as market context, and can still be toggled,
//   they just don't feed the median/average $/sqft.
//
// true = included sold + active comps both feed the ARV math.
//
// This is the only place the behaviour is defined — flip it and the ARV
// panel, the comp tables, and the math section all follow.
export const INCLUDE_ACTIVE_IN_CORE_ARV = false;
