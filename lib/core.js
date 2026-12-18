/*
 * 10MS Audit core — matching logic ported VERBATIM from the Apps Script
 * ("Project Tracking Automation"). Everything between the PORTED markers is
 * the exact same source as the sheet script, so a row that is Listed / Missing
 * in the sheet gets the same result here. Only the network layer (fetching
 * steps/contents) is new: it lives in audit.js and runs in parallel.
 *
 * To update the logic later: paste the changed function from Code.gs over
 * the same-named function below.
 */
/* eslint-disable */
const MAPPING_SHEET_NAME = "Prog+Course";
const REPORT_STATUS_FIRST_COLUMN_ = 8;    // H = Daily Exam
const REPORT_STATUS_LAST_COLUMN_ = 11;    // K = Lecture Sheet
const DEBUG = process.env.AUDIT_DEBUG === "1";
const Logger = {
  log(fmt, ...args) {
    if (!DEBUG) return;
    let i = 0;
    console.log(String(fmt).replace(/%s/g, () => String(args[i++])));
  }
};

// ===== PORTED: constants =====
const PROGRAM_ALIAS_RULES_ = [
  {
    schedule: /^hsc\s*27\s*ob\b/i,
    mappingClasses: ["HSC 27 OB"]
  },
  {
    schedule: /^online\s*batch\s*2026$/i,
    useScheduleClass: true
  },
  {
    schedule: /^ssc\s*27\s*শেষ\s*মুহূর্তের\s*প্রস্তুতি/i,
    mappingClasses: ["SSC SMP 27"],
    exactProgram: true
  },
  {
    schedule: /^hsc\s*27\s*শেষ\s*মুহূর্তের\s*প্রস্তুতি/i,
    mappingClasses: ["HSC 27 SMP"],
    exactProgram: true
  },
  {
    schedule: /ভার্সিটি\s*a\s*unit.*গুচ্ছ.*২০২৬/i,
    mappingPrograms: [
      "Varsity A Unit + GST Admission Course - 2026"
    ]
  },
  {
    schedule: /ভার্সিটি\s*b\s*unit.*ভার্সিটি\s*c\s*unit/i,
    mappingPrograms: [
      "Varsity B Unit + GST Admission Course - 2026",
      "Varsity C Unit + GST Admission Course - 2026"
    ]
  },
  {
    schedule: /ভার্সিটি\s*b\s*unit.*গুচ্ছ.*২০২৬/i,
    mappingPrograms: [
      "Varsity B Unit + GST Admission Course - 2026"
    ]
  },
  {
    schedule: /ভার্সিটি\s*c\s*unit.*গুচ্ছ.*২০২৬/i,
    mappingPrograms: [
      "Varsity C Unit + GST Admission Course - 2026"
    ]
  }
];

/*
 * [NEW] Program-name normalization fallback.
 * ------------------------------------------------------------
 * PROGRAM_ALIAS_RULES_ above is still checked first and behaves
 * exactly as before. Only when NO rule matches (which previously
 * meant an instant "Mapping Missing"), findMappings_() now compares
 * the schedule's program name with every "Program Name" in the
 * Prog+Course tab after normalizing both sides:
 *   - hidden characters, dashes, brackets, quotes removed
 *   - Bangla digits -> English digits
 *   - filler words below ignored ("ফ্রি", "free", "ও", ...)
 * A mapping row is accepted only if (a) the subject matches, (b) every
 * number in both names is identical (so "৫ম ... ২০২৬" can never match
 * "৬ষ্ঠ ... ২০২৬" or "... ২০২৫"), and (c) the word overlap is high.
 *
 * Example that used to fail:
 *   schedule : "৫ম শ্রেণি ফ্রি বার্ষিক ও বৃত্তি পরীক্ষা প্রস্তুতি ২০২৬"
 *   mapping  : "৫ম শ্রেণি - বার্ষিক ও বৃত্তি পরীক্ষা প্রস্তুতি ২০২৬"
 *
 * Optional: add a column named "Schedule Program" to Prog+Course and
 * put the exact program name used in Dashboard_ClassMat there. Rows
 * with that column filled are matched by it directly (strongest
 * signal). Several names can be separated with ";".
 */
const PROGRAM_FILLER_TOKENS_ = [
  "\u09AB\u09CD\u09B0\u09BF",   // ফ্রি
  "free",
  "\u0993",                     // ও
  "\u098F\u09AC\u0982",         // এবং
  "the",
  "of",
  "for"
];

const PROGRAM_SIMILARITY_THRESHOLD_ = 0.8;

// ===== PORTED: functions =====
function isSheetAuditableProgram_(programValue) {
  // Same normalizer every comparison in this file already uses:
  // hidden characters removed, lower-cased, Bangla digits -> 0-9.
  const text = normalizeMatchText_(programValue);

  if (!text) {
    return false;
  }

  return /(?:^|[^a-z0-9])(?:hsc|\u098F\u0987\u099A\u098F\u09B8\u09B8\u09BF)\s*[-_:.]?\s*(?:20)?(?:27|28)(?!\d)/i.test(
    text
  );
}

function parseMappings_(data) {
  if (!data || data.length <= 1) {
    return [];
  }

  const headerRow = findMappingHeaderRow_(data);

  if (headerRow < 0) {
    throw new Error(
      "Could not identify mapping headers in " + MAPPING_SHEET_NAME
    );
  }

  const headers = data[headerRow].map(function(header) {
    return String(header || "").trim();
  });

  const mappings = [];

  let carriedProgramName = "";
  let carriedClassName = "";

  for (let rowIndex = headerRow + 1; rowIndex < data.length; rowIndex++) {
    const row = data[rowIndex];

    const rawProgramName = getColValue_(
      row,
      headers,
      ["Program Name", "Program", "Course"]
    );

    const courseName = getColValue_(
      row,
      headers,
      ["Course Name", "Subject"]
    );

    const programId = getColValue_(
      row,
      headers,
      ["Program ID", "ProgramID"]
    );

    const productId = getColValue_(
      row,
      headers,
      ["Product ID", "ProductID"]
    );

    const courseId = getColValue_(
      row,
      headers,
      ["Course ID", "CourseID"]
    );

    const tagId = getColValue_(
      row,
      headers,
      ["Tag ID", "TagID", "Tag Id"]
    );

    const rawClassName = getColValue_(
      row,
      headers,
      ["Class"]
    );

    // [NEW] Optional column - exact program name(s) as written in
    // Dashboard_ClassMat. Absent column => "" => no effect.
    const scheduleProgramAlias = getColValue_(
      row,
      headers,
      [
        "Schedule Program",
        "Schedule Program Name",
        "Program Alias",
        "Dashboard Program"
      ]
    );

    if (rawProgramName) {
      carriedProgramName = rawProgramName;
    }

    if (rawClassName) {
      carriedClassName = rawClassName;
    }

    const programName =
      rawProgramName || carriedProgramName;

    const className =
      rawClassName || carriedClassName;

    if (!courseName || !programId || !courseId) {
      continue;
    }

    mappings.push({
      programName: String(programName || "").trim(),
      subjectName: String(courseName || "").trim(),
      classCode: String(className || "").trim(),
      programIds: parseIDList_(programId),
      productIds: parseIDList_(productId),
      courseIds: parseIDList_(courseId),
      tagIds: parseIDList_(tagId),
      scheduleAliases: String(scheduleProgramAlias || "")
        .split(/[;|\n]+/)
        .map(programKey_)
        .filter(Boolean)
    });
  }

  return mappings;
}

function findMappingHeaderRow_(data) {
  let bestRow = -1;
  let bestScore = 0;

  for (let rowIndex = 0; rowIndex < Math.min(data.length, 30); rowIndex++) {
    const rowKeys = data[rowIndex].map(function(value) {
      return norm_(value);
    });

    let score = 0;

    [
      "Program Name",
      "Course Name",
      "Program ID",
      "Product ID",
      "Course ID",
      "Class",
      "TagID"
    ].forEach(function(header) {
      if (rowKeys.indexOf(norm_(header)) !== -1) {
        score++;
      }
    });

    if (score > bestScore) {
      bestScore = score;
      bestRow = rowIndex;
    }
  }

  return bestScore >= 4 ? bestRow : -1;
}

function findMappings_(
  mappings,
  scheduleProgram,
  scheduleClass,
  scheduleSubject
) {
  const programText = String(scheduleProgram || "").trim();
  const subjectKey = subjectKey_(scheduleSubject);

  if (!programText || !subjectKey) {
    return [];
  }

  // [FIX] Rules are tested against the raw text first (old behaviour)
  // and then against a cleaned copy (hidden characters removed,
  // whitespace collapsed) - the second test can only ADD matches.
  const cleanedProgramText = cleanText_(programText);

  const rule = PROGRAM_ALIAS_RULES_.find(function(aliasRule) {
    aliasRule.schedule.lastIndex = 0;

    if (aliasRule.schedule.test(programText)) {
      return true;
    }

    aliasRule.schedule.lastIndex = 0;
    return aliasRule.schedule.test(cleanedProgramText);
  });

  if (!rule) {
    // [FIX] Previously: return [] -> "Mapping Missing" for every
    // program without a hand-written rule, even when Prog+Course
    // already had its rows. Now fall back to normalized name matching.
    return findMappingsByProgramName_(
      mappings,
      scheduleProgram,
      scheduleClass,
      subjectKey
    );
  }

  const ruleMatches = findMappingsByRule_(
    rule,
    mappings,
    scheduleProgram,
    scheduleClass,
    subjectKey
  );

  if (ruleMatches.length) {
    return ruleMatches;
  }

  // [FIX] A rule matched but produced nothing (would have been
  // "Mapping Missing"): give the name-based fallback a chance too.
  return findMappingsByProgramName_(
    mappings,
    scheduleProgram,
    scheduleClass,
    subjectKey
  );
}

function findMappingsByRule_(
  rule,
  mappings,
  scheduleProgram,
  scheduleClass,
  subjectKey
) {

  const allowedClasses = (
    rule.useScheduleClass
      ? [scheduleClass]
      : (rule.mappingClasses || [])
  )
    .map(classCodeKey_)
    .filter(Boolean);

  const allowedPrograms = (rule.mappingPrograms || [])
    .map(programKey_)
    .filter(Boolean);

  const scheduleProgramKey = programKey_(scheduleProgram);

  return mappings.filter(function(mapping) {
    if (subjectKey_(mapping.subjectName) !== subjectKey) {
      return false;
    }

    const mappingClassKey = classCodeKey_(mapping.classCode);
    const mappingProgramKey = programKey_(mapping.programName);

    if (rule.exactProgram) {
      return (
        programListContains_(
          mapping.programName,
          scheduleProgramKey
        ) &&
        (
          !allowedClasses.length ||
          allowedClasses.indexOf(mappingClassKey) !== -1
        )
      );
    }

    if (allowedPrograms.length) {
      return allowedPrograms.indexOf(mappingProgramKey) !== -1;
    }

    if (allowedClasses.length) {
      return allowedClasses.indexOf(mappingClassKey) !== -1;
    }

    return false;
  }).filter(function(mapping) {
    return buildIdPairs_(
      mapping.programIds,
      mapping.courseIds,
      mapping.productIds,
      mapping.tagIds
    ).length > 0;
  });
}

function programListContains_(mappingProgram, targetProgramKey) {
  return String(mappingProgram || "")
    .split(/\]\s*,\s*(?=ssc|ভার্সিটি)|[;|\n]+/i)
    .map(programKey_)
    .filter(Boolean)
    .indexOf(targetProgramKey) !== -1;
}

function findMappingsByProgramName_(
  mappings,
  scheduleProgram,
  scheduleClass,
  subjectKey
) {
  const scheduleProgramKey = programKey_(scheduleProgram);

  if (!scheduleProgramKey || !subjectKey) {
    return [];
  }

  const subjectMatches = mappings.filter(function(mapping) {
    return (
      subjectKey_(mapping.subjectName) === subjectKey &&
      buildIdPairs_(
        mapping.programIds,
        mapping.courseIds,
        mapping.productIds,
        mapping.tagIds
      ).length > 0
    );
  });

  if (!subjectMatches.length) {
    return [];
  }

  const aliasMatches = subjectMatches.filter(function(mapping) {
    return (mapping.scheduleAliases || []).indexOf(scheduleProgramKey) !== -1;
  });

  if (aliasMatches.length) {
    return preferSameClass_(aliasMatches, scheduleClass);
  }

  let bestScore = 0;
  let bestMatches = [];

  subjectMatches.forEach(function(mapping) {
    const score = programNameSimilarity_(
      scheduleProgram,
      mapping.programName
    );

    if (score < PROGRAM_SIMILARITY_THRESHOLD_) {
      return;
    }

    if (score > bestScore) {
      bestScore = score;
      bestMatches = [mapping];
    } else if (score === bestScore) {
      bestMatches.push(mapping);
    }
  });

  if (bestMatches.length) {
    Logger.log(
      'Program matched by normalized name (score=%s): schedule="%s" -> mapping="%s"',
      bestScore.toFixed(2),
      scheduleProgram,
      bestMatches[0].programName
    );
  }

  return preferSameClass_(bestMatches, scheduleClass);
}

function preferSameClass_(candidates, scheduleClass) {
  const scheduleClassKey = classCodeKey_(scheduleClass);

  if (!scheduleClassKey || candidates.length <= 1) {
    return candidates;
  }

  const sameClass = candidates.filter(function(mapping) {
    return classCodeKey_(mapping.classCode) === scheduleClassKey;
  });

  return sameClass.length ? sameClass : candidates;
}

function programNameSimilarity_(scheduleProgram, mappingProgramCell) {
  const scheduleTokens = programTokens_(scheduleProgram);

  if (!scheduleTokens.length) {
    return 0;
  }

  const cell = String(mappingProgramCell || "");

  const parts = [cell].concat(
    cell.split(/\]\s*,\s*|[;|\n]+/)
  );

  let best = 0;

  parts.forEach(function(part) {
    const partTokens = programTokens_(part);

    if (!partTokens.length) {
      return;
    }

    // Every number must be identical on both sides (class, year, unit).
    if (
      programNumbers_(scheduleTokens).join(",") !==
      programNumbers_(partTokens).join(",")
    ) {
      return;
    }

    const partSet = {};

    partTokens.forEach(function(token) {
      partSet[token] = true;
    });

    const common = scheduleTokens.filter(function(token) {
      return partSet[token];
    }).length;

    if (common < 2) {
      return;
    }

    best = Math.max(
      best,
      common / Math.max(scheduleTokens.length, partTokens.length)
    );
  });

  return best;
}

function programTokens_(value) {
  const seen = {};

  return programKey_(value)
    .split(/\s+/)
    .filter(function(token) {
      if (
        !token ||
        seen[token] ||
        PROGRAM_FILLER_TOKENS_.indexOf(token) !== -1
      ) {
        return false;
      }

      seen[token] = true;
      return true;
    });
}

function programNumbers_(tokens) {
  const numbers = [];

  tokens.forEach(function(token) {
    (token.match(/\d+/g) || []).forEach(function(number) {
      numbers.push(String(Number(number)));
    });
  });

  return numbers.sort();
}

function subjectKey_(value) {
  const key = canonicalComparable_(value, false);

  const aliases = {
    "h math": "higher math",
    "higher mathematics": "higher math",
    "general mathematics": "general math",
    "finance banking": "finance and banking",
    "finance & banking": "finance and banking",
    "civics and citizenship": "civics",
    "civics citizenship": "civics",
    "bgs": "bangladesh and global studies",
    "bangladesh global studies":
      "bangladesh and global studies",
    "business studies":
      "business entrepreneurship",
    "entrepreneurship":
      "business entrepreneurship",
    "gk bangladesh affairs":
      "gk bangladesh affairs"
  };

  return aliases[key] || key;
}

function classCodeKey_(value) {
  return canonicalComparable_(value, false)
    .replace(/\bonline\s*batch\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function programKey_(value) {
  return canonicalComparable_(value, false)
    .replace(/\bonline\s+batch\b/g, "online batch")
    .replace(/\bgst\b/g, "গুচ্ছ")
    .replace(/\badmission\b/g, "এডমিশন")
    .replace(/\bcourse\b/g, "কোর্স")
    .replace(/\s+/g, " ")
    .trim();
}

function parseIDList_(value) {
  if (
    value === "" ||
    value === undefined ||
    value === null
  ) {
    return [];
  }

  return String(value)
    .split(/[,;/|\n]+/)
    .map(function(item) {
      return item.trim();
    })
    .filter(Boolean);
}

function buildIdPairs_(
  programIds,
  courseIds,
  productIds,
  tagIds
) {
  programIds = programIds || [];
  courseIds = courseIds || [];
  productIds = productIds || [];
  tagIds = tagIds || [];

  const count = Math.max(
    programIds.length,
    courseIds.length,
    productIds.length,
    tagIds.length
  );

  const results = [];
  const seen = {};

  function valueAt_(list, index) {
    if (!list.length) {
      return "";
    }

    if (list.length === 1) {
      return list[0];
    }

    return list[index] || "";
  }

  for (let index = 0; index < count; index++) {
    const programId = valueAt_(programIds, index);
    const courseId = valueAt_(courseIds, index);
    const productId = valueAt_(productIds, index);
    const rawTagId = valueAt_(tagIds, index);

    const tagId = String(
      rawTagId === "" ||
      rawTagId === undefined ||
      rawTagId === null
        ? "0"
        : rawTagId
    );

    if (!programId || !courseId) {
      continue;
    }

    const key =
      String(programId) +
      ":" +
      String(courseId) +
      ":" +
      tagId;

    if (seen[key]) {
      continue;
    }

    seen[key] = true;

    results.push({
      programId: String(programId),
      productId: String(productId || ""),
      courseId: String(courseId),
      tagId: tagId
    });
  }

  return results;
}

function mergeAuditResults_(current, incoming) {
  if (!current) {
    return incoming;
  }

  return {
    exam: chooseListedStatus_(
      current.exam,
      incoming.exam
    ),
    recorded: chooseListedStatus_(
      current.recorded,
      incoming.recorded
    ),
    slide: chooseListedStatus_(
      current.slide,
      incoming.slide
    ),
    sheet: chooseListedStatus_(
      current.sheet,
      incoming.sheet
    ),
    foundCount:
      statusIsListed_(
        chooseListedStatus_(current.exam, incoming.exam)
      ) +
      statusIsListed_(
        chooseListedStatus_(
          current.recorded,
          incoming.recorded
        )
      ) +
      statusIsListed_(
        chooseListedStatus_(current.slide, incoming.slide)
      ) +
      statusIsListed_(
        chooseListedStatus_(current.sheet, incoming.sheet)
      )
  };
}

function chooseListedStatus_(first, second) {
  if (statusHasUrl_(first)) {
    return first;
  }

  if (statusHasUrl_(second)) {
    return second;
  }

  if (statusIsListed_(first)) {
    return first;
  }

  if (statusIsListed_(second)) {
    return second;
  }

  if (first === "API Error" && second === "Missing") {
    return first;
  }

  return second || first || "Missing";
}

function statusHasUrl_(status) {
  return /^=HYPERLINK\(/i.test(String(status || ""));
}

function statusIsListed_(status) {
  return (
    statusHasUrl_(status) ||
    String(status || "") === "Listed"
  ) ? 1 : 0;
}

function allStatus_(text) {
  return {
    exam: text,
    recorded: text,
    slide: text,
    sheet: text,
    foundCount: 0
  };
}

function uniqueStrings_(values) {
  const seen = {};

  return (values || [])
    .map(function(value) {
      return String(
        value === undefined || value === null
          ? ""
          : value
      );
    })
    .filter(function(value) {
      if (!value || seen[value]) {
        return false;
      }

      seen[value] = true;
      return true;
    });
}

function findMatchingSteps_(
  steps,
  scheduledChapter,
  scheduledTitle,
  preferredLanguage
) {
  const exactMatches = [];
  const fallbackMatches = [];

  // [NEW] Multi-part schedules ("A\n, B\n, C", "অধ্যায় ১: X, অধ্যায় ১৪: Y",
  // "X + Y", "X & Y") - each part is also tried on its own.
  const hasChapter = Boolean(canonicalComparable_(scheduledChapter, true));
  const scheduleParts = splitScheduleSegments_(
    hasChapter ? scheduledChapter : scheduledTitle
  );
  const segmentMatches = [];

  (steps || []).forEach(function(step) {
    if (
      preferredLanguage &&
      step.language &&
      step.language !== preferredLanguage
    ) {
      return;
    }

    const stepName = localizedForLanguage_(
      step,
      preferredLanguage
    );

    let eligible = false;

    if (canonicalComparable_(scheduledChapter, true)) {
      eligible = strictChapterMatch_(
        stepName,
        scheduledChapter
      );
    } else {
      eligible = strictTopicMatch_(
        stepName,
        scheduledTitle,
        ""
      );
    }

    const score = calculateStepRank_(
      stepName,
      scheduledChapter,
      scheduledTitle,
      preferredLanguage,
      step.language
    );

    if (eligible) {
      exactMatches.push({
        step: step,
        score: score
      });
    }

    if (
      scheduleParts.length >= 2 &&
      stepMatchesAnySegment_(stepName, scheduleParts, hasChapter)
    ) {
      segmentMatches.push({
        step: step,
        score: score
      });
    }

    if (eligible) {
      return;
    }

    /*
     * [FIX] Step-level fallback tier.
     * strictChapterMatch_/strictTopicMatch_ require an exact chapter
     * number or an exact normalized-text match. Real-world chapter
     * labels (e.g. "Unit 7", spelled-out ordinals, minor rewording)
     * can legitimately refer to the same step while failing that
     * exact test. Rather than silently reporting "Missing" for a
     * class that genuinely exists on the platform, keep a
     * high-similarity fallback candidate and only use it when
     * nothing passed the strict test above.
     */
    // [FIX] Raised from 0.55 -> 0.7, same reasoning as the
    // content-level fallback below: two different chapters can
    // share enough generic wording to clear a low bar by accident,
    // and a wrong chapter match is far more damaging (it pulls in
    // that chapter's exam/recorded/slide/sheet as if they were this
    // one's) than reporting "Missing" and prompting a manual check.
    if (score >= 0.7) {
      fallbackMatches.push({
        step: step,
        score: score
      });

      Logger.log(
        'Step fallback candidate (score=%s): api="%s" vs chapter="%s" / title="%s"',
        score.toFixed(2),
        stepName,
        scheduledChapter,
        scheduledTitle
      );
    }
  });

  exactMatches.sort(function(first, second) {
    return second.score - first.score;
  });

  fallbackMatches.sort(function(first, second) {
    return second.score - first.score;
  });

  /*
   * If several API steps share the same explicit chapter number,
   * check each exact-number step. Resource-title validation later
   * prevents a neighbouring class from being accepted.
   */
  if (exactMatches.length) {
    // [NEW] Plus any step that exactly matches one PART of a
    // multi-part chapter (e.g. the "অধ্যায় ১৪" half of "অধ্যায় ১ ...,
    // অধ্যায় ১৪ ..."). Purely additive: the exact steps are still all
    // checked, so nothing that was Listed before can become Missing.
    return uniqueSteps_(
      exactMatches.concat(segmentMatches).map(function(item) {
        return item.step;
      })
    );
  }

  if (segmentMatches.length) {
    Logger.log(
      'Using segment step match: chapter="%s" title="%s" -> %s step(s)',
      scheduledChapter,
      scheduledTitle,
      segmentMatches.length
    );

    // Keep the old single best fuzzy candidate too (additive).
    return uniqueSteps_(
      segmentMatches
        .concat(fallbackMatches.slice(0, 1))
        .map(function(item) {
          return item.step;
        })
    );
  }

  // [FIX] Only fall back when no strict match exists at all, and
  // only take the single best-scoring candidate to avoid pulling in
  // an unrelated chapter.
  if (fallbackMatches.length) {
    Logger.log(
      'Using step fallback match: chapter="%s" title="%s" -> "%s"',
      scheduledChapter,
      scheduledTitle,
      localizedForLanguage_(fallbackMatches[0].step, preferredLanguage)
    );

    return [fallbackMatches[0].step];
  }

  return [];
}

function calculateStepRank_(
  stepName,
  chapter,
  title,
  preferredLanguage,
  stepLanguage
) {
  let rank =
    matchScore_(stepName, chapter) * 0.75 +
    matchScore_(stepName, title) * 0.25;

  if (
    preferredLanguage &&
    stepLanguage === preferredLanguage
  ) {
    rank += 0.05;
  }

  return rank;
}

function strictChapterMatch_(
  apiStepName,
  scheduledChapter
) {
  const apiVariants = splitLocalizedVariants_(apiStepName);
  const scheduleVariants =
    splitLocalizedVariants_(scheduledChapter);

  return apiVariants.some(function(apiValue) {
    return scheduleVariants.some(function(scheduleValue) {
      const apiNumber =
        extractChapterNumber_(apiValue);

      const scheduleNumber =
        extractChapterNumber_(scheduleValue);

      if (
        apiNumber &&
        scheduleNumber &&
        apiNumber !== scheduleNumber
      ) {
        return false;
      }

      /*
       * Program + course are already mapped exactly.
       * Therefore an equal explicit chapter number is a safe
       * chapter identity, even if one side shortens the name.
       */
      if (
        apiNumber &&
        scheduleNumber &&
        apiNumber === scheduleNumber
      ) {
        return true;
      }

      const apiCore = chapterCore_(apiValue);
      const scheduleCore = chapterCore_(scheduleValue);

      if (!apiCore || !scheduleCore) {
        return false;
      }

      return apiCore === scheduleCore;
    });
  });
}

function splitLocalizedVariants_(value) {
  return String(value || "")
    .split(/\s*\|\s*/)
    .map(function(item) {
      return item.trim();
    })
    .filter(Boolean);
}

function extractChapterNumber_(value) {
  const text = normalizeChapterNumber_(
    normalizeMatchText_(value)
  );

  // [FIX] "Unit" is a chapter-number label just as much as
  // "chapter"/"অধ্যায়" (English-medium subjects use "Unit N"
  // instead of "Chapter N"). Missing this meant every Unit-based
  // chapter (English 1st/2nd Paper, etc.) fell through to the
  // strict full-text comparison below and mismatched on the
  // smallest wording difference.
  const labelledMatch = text.match(
    /(?:chapter|অধ্যায়|অধ্যায়|unit)\s*[-:#]?\s*(\d+)/i
  );

  if (labelledMatch) {
    return String(Number(labelledMatch[1]));
  }

  return "";
}

function chapterCore_(value) {
  return canonicalComparable_(
    normalizeChapterNumber_(value),
    false
  )
    .replace(/\bchapter\s*\d*\b/gi, " ")
    .replace(/\bunit\s*\d*\b/gi, " ") // [FIX] mirror "chapter" stripping for "unit"
    .replace(/অধ্যায়\s*\d*|অধ্যায়\s*\d*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTagId_(tagId) {
  if (
    tagId === "" ||
    tagId === undefined ||
    tagId === null
  ) {
    return "0";
  }

  return String(tagId);
}

function evaluateContents_(
  contents,
  chapter,
  classTitle,
  preferredLanguage
) {
  const exam = findContent_(
    contents,
    "exam",
    chapter,
    classTitle,
    preferredLanguage
  );

  const recorded = findContent_(
    contents,
    "recorded",
    chapter,
    classTitle,
    preferredLanguage
  );

  const slide = findContent_(
    contents,
    "slide",
    chapter,
    classTitle,
    preferredLanguage
  );

  const sheet = findContent_(
    contents,
    "sheet",
    chapter,
    classTitle,
    preferredLanguage
  );

  return {
    exam: resourceStatus_(exam),
    recorded: resourceStatus_(recorded),
    slide: resourceStatus_(slide),
    sheet: resourceStatus_(sheet),
    foundCount:
      Number(Boolean(exam)) +
      Number(Boolean(recorded)) +
      Number(Boolean(slide)) +
      Number(Boolean(sheet))
  };
}

function findContent_(
  contents,
  wanted,
  chapter,
  classTitle,
  preferredLanguage
) {
  const candidates = (contents || []).filter(
    function(content) {
      if (!contentKind_(content, wanted)) {
        return false;
      }

      if (
        preferredLanguage &&
        content.language &&
        content.language !== preferredLanguage
      ) {
        return false;
      }

      return true;
    }
  );

  if (!candidates.length) {
    Logger.log(
      'No "%s"-type content at all for chapter="%s" title="%s" (nothing in the fetched payload matched the type/name patterns)',
      wanted,
      chapter,
      classTitle
    );
    return null;
  }

  /*
   * Lecture sheet is chapter-level.
   * The parent step was already validated as the correct chapter.
   */
  if (wanted === "sheet") {
    return (
      candidates.find(function(content) {
        return Boolean(content.url);
      }) ||
      candidates[0] ||
      null
    );
  }

  // [FIX] Tier 1: existing strict exact-title matching (unchanged
  // behaviour/priority - anything that used to match still matches
  // the same way, first).
  const validMatches = [];

  candidates.forEach(function(content) {
    const selectedName = localizedForLanguage_(
      content,
      preferredLanguage
    );

    const strippedName =
      stripResourceLabel_(selectedName);

    const eligible = strictTopicMatch_(
      strippedName,
      classTitle,
      chapter
    );

    if (!eligible) {
      return;
    }

    validMatches.push({
      content: content,
      score:
        matchScore_(strippedName, classTitle) * 0.85 +
        matchScore_(strippedName, chapter) * 0.15
    });
  });

  validMatches.sort(function(first, second) {
    if (
      Boolean(second.content.url) !==
      Boolean(first.content.url)
    ) {
      return second.content.url ? 1 : -1;
    }

    return second.score - first.score;
  });

  if (validMatches.length) {
    return validMatches[0].content;
  }

  /*
   * [NEW] Tier 1.5: multi-line / multi-part class titles.
   * A title like "পাঠ ৪-৫ঃ স্নেহ পদার্থ\nপাঠ ৬ঃ খাদ্যপ্রাণ বা ভিটামিন"
   * is split into parts ("স্নেহ পদার্থ", "খাদ্যপ্রাণ বা ভিটামিন" - the
   * "পাঠ ৪-৫" label and list numbers are ignored). A resource is accepted
   * when ALL of its own parts are among the title's parts, or ALL of the
   * title's parts are among the resource's parts - i.e. one is an exact
   * subset of the other, part by part. A resource that only shares one
   * part with a different class (partial overlap) is still rejected, and
   * Part/পর্ব numbers must still agree, so this cannot produce the
   * cross-topic false "Listed" the Tier 2 comments below warn about.
   */
  const segmentMatch = findSegmentContentMatch_(
    candidates,
    classTitle,
    chapter,
    preferredLanguage
  );

  if (segmentMatch) {
    Logger.log(
      'Using segment match for "%s": resource="%s" vs title="%s"',
      wanted,
      localizedForLanguage_(segmentMatch, preferredLanguage),
      classTitle
    );

    return segmentMatch;
  }

  /*
   * [FIX] Tier 2 fallback only - the earlier "Tier 3: sole
   * candidate" fallback has been REMOVED. It assumed that if a
   * step (chapter) had exactly one candidate of a given resource
   * type, that candidate must belong to whichever class title was
   * being checked. That assumption is false whenever a chapter/step
   * legitimately covers several distinct class topics and only ONE
   * of them has that resource published so far - e.g. topic A's
   * Lecture Slide exists but topic B's doesn't yet (topic B hasn't
   * even had its live class recorded). The sole-candidate rule then
   * confidently reported topic A's slide as topic B's, producing a
   * wrong "Listed" for content that plainly does not exist for that
   * class. A false "Listed" is worse than a false "Missing" here -
   * it hides a real gap - so that shortcut is gone.
   *
   * What remains: accept the best-scoring candidate only when it
   * clearly and specifically matches this class title (high
   * similarity, not just a shared generic word like "বিভাগ"), and
   * never cross a Part/পর্ব boundary.
   */
  const scoredFallback = candidates
    .map(function(content) {
      const selectedName = localizedForLanguage_(
        content,
        preferredLanguage
      );

      const strippedName = stripResourceLabel_(selectedName);

      const resourcePart = extractPartMarker_(strippedName);
      const scheduledPart = extractPartMarker_(classTitle);

      if (
        (resourcePart || scheduledPart) &&
        resourcePart !== scheduledPart
      ) {
        return null;
      }

      const score =
        matchScore_(strippedName, classTitle) * 0.85 +
        matchScore_(strippedName, chapter) * 0.15;

      return { content: content, score: score };
    })
    .filter(Boolean)
    .sort(function(first, second) {
      if (
        Boolean(second.content.url) !== Boolean(first.content.url)
      ) {
        return second.content.url ? 1 : -1;
      }

      return second.score - first.score;
    });

  const bestFallback = scoredFallback[0];

  // [FIX] Raised from 0.45 -> 0.7. Two genuinely different topics
  // under the same chapter can still share a generic connector word
  // (e.g. "বিভাগ" / "বিষয়" / "part") and clear a low bar by
  // accident, which is exactly how the cross-topic false "Listed"
  // happened. 0.7 still comfortably accepts real near-duplicates
  // (reordered clauses, minor rewording of the SAME topic) while
  // rejecting a different topic that only overlaps on filler words.
  if (bestFallback && bestFallback.score >= 0.7) {
    Logger.log(
      'Using fuzzy-match fallback for "%s" (score=%s): resource="%s" vs title="%s"',
      wanted,
      bestFallback.score.toFixed(2),
      localizedForLanguage_(bestFallback.content, preferredLanguage),
      classTitle
    );

    return bestFallback.content;
  }

  Logger.log(
    'Rejected all "%s" candidates for chapter="%s" title="%s" (%s candidate(s) seen, none passed strict/fuzzy checks - reporting Missing rather than risk a wrong match)',
    wanted,
    chapter,
    classTitle,
    candidates.length
  );

  return null;
}

function strictTopicMatch_(
  resourceTitle,
  scheduledTitle,
  chapter
) {
  const resourcePart =
    extractPartMarker_(resourceTitle);

  const scheduledPart =
    extractPartMarker_(scheduledTitle);

  /*
   * If either side contains an explicit Part/পর্ব marker,
   * both sides must contain the same number.
   */
  if (
    (resourcePart || scheduledPart) &&
    resourcePart !== scheduledPart
  ) {
    return false;
  }

  const resourceFull =
    canonicalComparable_(resourceTitle, false);

  const scheduledFull =
    canonicalComparable_(scheduledTitle, false);

  if (
    resourceFull &&
    scheduledFull &&
    resourceFull === scheduledFull
  ) {
    return true;
  }

  const resourceCore =
    topicCore_(resourceTitle, chapter);

  const scheduledCore =
    topicCore_(scheduledTitle, chapter);

  if (!resourceCore || !scheduledCore) {
    return false;
  }

  return resourceCore === scheduledCore;
}

function topicCore_(title, chapter) {
  const chapterTokens = canonicalComparable_(
    chapter,
    true
  )
    .split(/\s+/)
    .filter(Boolean);

  const chapterSet = {};

  chapterTokens.forEach(function(token) {
    chapterSet[token] = true;
  });

  return canonicalComparable_(title, false)
    .split(/\s+/)
    .filter(Boolean)
    .filter(function(token) {
      return !chapterSet[token];
    })
    .filter(function(token) {
      return [
        "chapter",
        "unit",
        "অধ্যায়",
        "অধ্যায়",
        "topic",
        "গদ্য",
        "পদ্য"
      ].indexOf(token) === -1;
    })
    .join(" ")
    .trim();
}

function stripResourceLabel_(value) {
  return String(value || "")
    .replace(
      /daily\s*exam|recorded\s*(live\s*)?class|upcoming\s*(live\s*)?class|lecture\s*slide|lecture\s*sheet|slide|sheet|ডেইলি\s*এক্সাম|রেকর্ডেড(?:\s*ক্লাস)?|আপকামিং(?:\s*লাইভ)?(?:\s*ক্লাস)?|লাইভ\s*ক্লাস|লেকচার\s*স্লাইড|লেকচার\s*শিট|স্লাইড|শিট|শীট/gi,
      " "
    )
    .replace(/^\s*[:\uFF1A\-\u2013\u2014|]+\s*/, "")
    .trim();
}

function splitScheduleSegments_(value) {
  const text = cleanText_(value, true);

  if (!text) {
    return [];
  }

  const seen = {};
  const parts = [];

  text
    .split(/\s*(?:\n|;|,|\u060C|\s\+\s|\s&\s|\s\/\s)\s*/)
    .forEach(function(raw) {
      const trimmed = String(raw || "").trim();
      const key = segmentKey_(trimmed);

      if (
        !key ||
        key.replace(/\s+/g, "").length < 3 ||
        /^[\d\s]+$/.test(key) ||
        seen[key]
      ) {
        return;
      }

      seen[key] = true;
      parts.push({ raw: trimmed, key: key });
    });

  return parts;
}

function segmentKey_(value) {
  return canonicalComparable_(value, false)
    // leading list number: "১) মাসি-পিসি" -> "মাসি পিসি"
    .replace(/^\d{1,2}\s+(?=\D)/, "")
    // leading lesson label: "পাঠ ৪-৫ঃ স্নেহ পদার্থ" -> "স্নেহ পদার্থ"
    .replace(
      /^(?:\u09AA\u09BE\u09A0|lessons?|topic|\u099F\u09AA\u09BF\u0995)(?:\s+\d+)+\s*/,
      ""
    )
    .trim();
}

function stepMatchesAnySegment_(stepName, parts, hasChapter) {
  const stepKeys = splitLocalizedVariants_(stepName).map(segmentKey_);

  return parts.some(function(part) {
    if (stepKeys.indexOf(part.key) !== -1) {
      return true;
    }

    return hasChapter
      ? strictChapterMatch_(stepName, part.raw)
      : strictTopicMatch_(stepName, part.raw, "");
  });
}

function uniqueSteps_(steps) {
  const seen = {};

  return steps.filter(function(step) {
    const id = String(step && step.id);

    if (!step || seen[id]) {
      return false;
    }

    seen[id] = true;
    return true;
  });
}

function findSegmentContentMatch_(
  candidates,
  classTitle,
  chapter,
  preferredLanguage
) {
  const titleKeys = splitScheduleSegments_(classTitle).map(function(part) {
    return part.key;
  });

  if (!titleKeys.length) {
    return null;
  }

  const scheduledPart = extractPartMarker_(classTitle);

  function isSubset_(small, large) {
    return small.length > 0 && small.every(function(key) {
      return large.indexOf(key) !== -1;
    });
  }

  const matches = [];

  candidates.forEach(function(content) {
    const strippedName = stripResourceLabel_(
      localizedForLanguage_(content, preferredLanguage)
    );

    const resourcePart = extractPartMarker_(strippedName);

    if (
      (resourcePart || scheduledPart) &&
      resourcePart !== scheduledPart
    ) {
      return;
    }

    const accepted = splitLocalizedVariants_(strippedName).some(
      function(variant) {
        const resourceKeys = splitScheduleSegments_(
          stripResourceLabel_(variant)
        ).map(function(part) {
          return part.key;
        });

        // Single part on both sides = plain title comparison, which
        // the original tiers already handle - don't second-guess it.
        if (titleKeys.length < 2 && resourceKeys.length < 2) {
          return false;
        }

        return (
          isSubset_(resourceKeys, titleKeys) ||
          isSubset_(titleKeys, resourceKeys)
        );
      }
    );

    if (!accepted) {
      return;
    }

    matches.push({
      content: content,
      score:
        matchScore_(strippedName, classTitle) * 0.85 +
        matchScore_(strippedName, chapter) * 0.15
    });
  });

  matches.sort(function(first, second) {
    if (Boolean(second.content.url) !== Boolean(first.content.url)) {
      return second.content.url ? 1 : -1;
    }

    return second.score - first.score;
  });

  return matches.length ? matches[0].content : null;
}

function extractPartMarker_(value) {
  const text = normalizeMatchText_(value);

  const match = text.match(
    /(?:পর্ব|part|পর্যায়|পর্যায়|session|class)\s*[-.:#]?\s*(\d+)/i
  );

  return match
    ? String(Number(match[1]))
    : "";
}

function contentKind_(content, wanted) {
  const type = norm_(content.type);
  const name = String(content.name || "").toLowerCase();

  if (wanted === "exam") {
    return (
      /exam|quiz|assessment|mcq|test/.test(type) ||
      /daily\s*exam|ডেইলি\s*এক্সাম|পরীক্ষা|কুইজ|mcq/i.test(name)
    );
  }

  if (wanted === "recorded") {
    return (
      /recorded|video|vod|liveclass|upcominglive|record/.test(type) ||
      /recorded|রেকর্ডেড|upcoming|আপকামিং|লাইভ\s*ক্লাস|রেকর্ডিং/i.test(name)
    );
  }

  if (wanted === "slide") {
    return (
      (
        /slide|ppt|presentation/.test(type) ||
        /slide|স্লাইড|প্রেজেন্টেশন|পিপিটি/i.test(name)
      ) &&
      !/sheet|note|শিট|শীট|নোট/i.test(
        type + " " + name
      )
    );
  }

  if (wanted === "sheet") {
    return (
      (
        /sheet|note|resource|worksheet|handout|pdf|material/.test(type) ||
        /sheet|note|শিট|শীট|নোট|ওয়ার্কশিট|হ্যান্ডআউট/i.test(name)
      ) &&
      !/slide|স্লাইড/i.test(name)
    );
  }

  return false;
}

function resourceStatus_(content) {
  if (!content) {
    return "Missing";
  }

  if (!content.url) {
    return "Listed";
  }

  const escapedUrl = String(content.url)
    .replace(/"/g, '""');

  return '=HYPERLINK("' +
    escapedUrl +
    '","Listed")';
}

function getContentLinkData_(
  content,
  contentType
) {
  const type = String(contentType || "").toLowerCase();

  const visibleName = localized_(
    content.name || content.title
  );

  const isExam =
    /exam|quiz|assessment/.test(type) ||
    /daily\s*exam|পরীক্ষা/i.test(visibleName);

  const isRecorded =
    /live|recorded|video|vod/.test(type) ||
    /recorded|রেকর্ডেড|upcoming|আপকামিং|লাইভ\s*ক্লাস/i
      .test(visibleName);

  const sources = [
    content,
    content.resource,
    content.content,
    content.data,
    content.payload,
    content.attributes,
    content.meta,
    content.details
  ];

  const mapContentId = valueFromObjects_(
    sources,
    [
      "map_content_id",
      "mapContentId",
      "content_map_id",
      "contentMapId"
    ]
  );

  const queryContentId = valueFromObjects_(
    sources,
    [
      "content_id",
      "contentId",
      "live_class_id",
      "liveClassId",
      "exam_id",
      "examId",
      "uuid",
      "slug",
      "id"
    ]
  );

  let routeId;

  if (isRecorded) {
    routeId = valueFromObjects_(
      sources,
      [
        "live_class_id",
        "liveClassId",
        "slug",
        "uuid",
        "content_id",
        "contentId",
        "id"
      ]
    );
  } else if (isExam) {
    routeId = valueFromObjects_(
      sources,
      [
        "exam_id",
        "examId",
        "slug",
        "uuid",
        "content_id",
        "contentId",
        "id"
      ]
    );
  } else {
    routeId = valueFromObjects_(
      sources,
      [
        "resource_id",
        "resourceId",
        "content_id",
        "contentId",
        "id",
        "slug",
        "uuid"
      ]
    );
  }

  routeId = routeId || queryContentId;

  return {
    route:
      isExam
        ? "exam"
        : (
          isRecorded
            ? "live-class"
            : "resource"
        ),
    routeId: routeId,
    contentId: queryContentId || routeId,
    mapContentId:
      mapContentId ||
      queryContentId ||
      routeId,
    subtype:
      valueFromObjects_(
        sources,
        [
          "subtype",
          "content_subtype",
          "contentSubtype"
        ]
      ) ||
      (isExam ? "question" : ""),
    boundSkus:
      valueFromObjects_(
        sources,
        [
          "bound_skus",
          "boundSkus",
          "skus",
          "sku_ids",
          "skuIds"
        ]
      )
  };
}

function buildContentUrl_(
  programId,
  courseId,
  stepId,
  productId,
  courseTitle,
  contentType,
  linkData,
  tagId
) {
  if (!linkData || !linkData.routeId) {
    return "";
  }

  const type = String(contentType || "").toLowerCase();
  let route = linkData.route || "resource";

  if (/exam|quiz|assessment/.test(type)) {
    route = "exam";
  } else if (/live|recorded|video|vod/.test(type)) {
    route = "live-class";
  }

  const query = [
    "tag_id=" + encodeURIComponent(
      normalizeTagId_(tagId)
    ),
    "step_id=" + encodeURIComponent(stepId),
    "content_id=" + encodeURIComponent(
      linkData.contentId || linkData.routeId
    ),
    "subtype=" + encodeURIComponent(
      linkData.subtype || ""
    ),
    "bound_skus=" + encodeURIComponent(
      serializeQueryValue_(linkData.boundSkus)
    ),
    "catalog_product_id=" + encodeURIComponent(
      productId || ""
    ),
    "course_title=" + encodeURIComponent(
      courseTitle || ""
    ),
    "map_content_id=" + encodeURIComponent(
      linkData.mapContentId ||
      linkData.contentId ||
      linkData.routeId
    )
  ].join("&");

  return (
    "https://10minuteschool.com/programs/learn/" +
    "program/" +
    encodeURIComponent(programId) +
    "/course/" +
    encodeURIComponent(courseId) +
    "/" +
    route +
    "/" +
    encodeURIComponent(linkData.routeId) +
    "/?" +
    query
  );
}

function serializeQueryValue_(value) {
  if (Array.isArray(value)) {
    return value.join(",");
  }

  if (
    value &&
    typeof value === "object"
  ) {
    return Object.keys(value)
      .map(function(key) {
        return value[key];
      })
      .filter(function(item) {
        return (
          item !== undefined &&
          item !== null &&
          String(item).trim() !== ""
        );
      })
      .join(",");
  }

  return String(value || "");
}

function extractUrl_(object) {
  if (!object || typeof object !== "object") {
    return "";
  }

  const directKeys = [
    "url",
    "file_url",
    "fileUrl",
    "resource_url",
    "resourceUrl",
    "download_url",
    "downloadUrl",
    "media_url",
    "mediaUrl",
    "link",
    "redirect_url",
    "redirectUrl"
  ];

  for (let index = 0; index < directKeys.length; index++) {
    const value = object[directKeys[index]];

    if (/^https?:\/\//i.test(String(value || ""))) {
      return String(value);
    }
  }

  const nestedKeys = [
    "file",
    "resource",
    "media",
    "attachment",
    "meta",
    "data",
    "content",
    "attributes",
    "details"
  ];

  for (let index = 0; index < nestedKeys.length; index++) {
    const nestedValue = object[nestedKeys[index]];

    if (
      !nestedValue ||
      nestedValue === object
    ) {
      continue;
    }

    const found = extractUrl_(nestedValue);

    if (found) {
      return found;
    }
  }

  return "";
}

function arrayFromApi_(data, preferredKeys) {
  if (Array.isArray(data)) {
    return data;
  }

  if (!data || typeof data !== "object") {
    return [];
  }

  for (let index = 0; index < preferredKeys.length; index++) {
    const key = preferredKeys[index];

    if (Array.isArray(data[key])) {
      return data[key];
    }
  }

  const nestedKeys = [
    "data",
    "payload",
    "result",
    "response"
  ];

  for (let index = 0; index < nestedKeys.length; index++) {
    const nested = data[nestedKeys[index]];

    if (
      nested &&
      nested !== data
    ) {
      const found = arrayFromApi_(
        nested,
        preferredKeys
      );

      if (found.length) {
        return found;
      }
    }
  }

  return [];
}

function localized_(value) {
  return localizedVariants_(value).all;
}

function localizedVariants_(value) {
  if (typeof value === "string") {
    const detectedLanguage =
      detectLanguage_([value]);

    return {
      all: value,
      bn: detectedLanguage === "bn" ? value : "",
      en: detectedLanguage === "en" ? value : ""
    };
  }

  if (!value || typeof value !== "object") {
    return {
      all: "",
      bn: "",
      en: ""
    };
  }

  const bn = String(
    value.bn ||
    value.bd ||
    value.bengali ||
    value.bangla ||
    ""
  ).trim();

  const en = String(
    value.en ||
    value.english ||
    ""
  ).trim();

  const fallback = String(
    value.value ||
    value.text ||
    value.name ||
    value.title ||
    ""
  ).trim();

  const all = [bn, en, fallback]
    .filter(function(item, index, array) {
      return item && array.indexOf(item) === index;
    })
    .join(" | ");

  return {
    all: all,
    bn: bn,
    en: en
  };
}

function localizedForLanguage_(
  item,
  preferredLanguage
) {
  if (
    preferredLanguage === "bn" &&
    item.nameBn
  ) {
    return item.nameBn;
  }

  if (
    preferredLanguage === "en" &&
    item.nameEn
  ) {
    return item.nameEn;
  }

  return (
    item.name ||
    item.nameBn ||
    item.nameEn ||
    ""
  );
}

function normalizeLanguage_(value) {
  const text = String(value || "")
    .trim()
    .toLowerCase();

  if (!text) {
    return "";
  }

  if (
    /^(bn|bn-bd|bangla|bengali|বাংলা)$/
      .test(text)
  ) {
    return "bn";
  }

  if (
    /^(en|en-us|en-gb|english|ইংরেজি)$/
      .test(text)
  ) {
    return "en";
  }

  return "";
}

function detectLanguage_(values) {
  const text = (
    Array.isArray(values)
      ? values
      : [values]
  )
    .map(function(value) {
      return String(value || "");
    })
    .join(" ");

  const banglaCount =
    (text.match(/[\u0980-\u09ff]/g) || []).length;

  const englishCount =
    (text.match(/[A-Za-z]/g) || []).length;

  if (!banglaCount && !englishCount) {
    return "";
  }

  return banglaCount >= englishCount * 0.35
    ? "bn"
    : "en";
}

function canonicalComparable_(value, isChapter) {
  let text = normalizeMatchText_(value)
    .normalize("NFKC")
    .replace(/য়/g, "য়")
    .replace(/[\u200b\u200c\u200d\ufeff]/g, " ")
    .replace(/ব্যাবহারিক/g, "ব্যবহারিক")
    .replace(/স্থানাংক/g, "স্থানাঙ্ক")
    .replace(/অনুু+/g, "অনু")
    .replace(/\band\b/g, " ")
    .replace(/&/g, " ");

  if (isChapter) {
    text = normalizeChapterNumber_(text)
      .replace(/\bchapter\b/gi, " ")
      .replace(/\bunit\b/gi, " ") // [FIX] mirror "chapter" stripping for "unit"
      .replace(/অধ্যায়|অধ্যায়/g, " ");
  }

  return text
    .replace(/[^a-z0-9\u0980-\u09ff]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map(function(word) {
      return /^\d+$/.test(word)
        ? String(Number(word))
        : word;
    })
    .join(" ")
    .trim();
}

function normalizeMatchText_(value) {
  const banglaDigits = {
    "০": "0",
    "১": "1",
    "২": "2",
    "৩": "3",
    "৪": "4",
    "৫": "5",
    "৬": "6",
    "৭": "7",
    "৮": "8",
    "৯": "9"
  };

  // [FIX] cleanText_ first: removes invisible characters (zero-width
  // joiners, BOM, direction marks, soft hyphens...), unifies Unicode
  // forms (e.g. precomposed "য়" vs "য"+"়", which previously made
  // "অধ্যায়" fail to match), unifies dashes/quotes and turns line
  // breaks/tabs/NBSP into single spaces. For ordinary text this is a
  // no-op, so existing matches are unaffected.
  return cleanText_(value)
    .toLowerCase()
    .replace(/[০-৯]/g, function(digit) {
      return banglaDigits[digit];
    })
    .replace(/ঃ/g, ":")
    .replace(/[\u2018\u2019\u201C\u201D"'`]/g, "")
    .replace(/(^|[^a-z0-9])0+(\d+)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanText_(value, keepLineBreaks) {
  let text = String(
    value === undefined || value === null ? "" : value
  );

  try {
    text = text.normalize("NFKC");
  } catch (error) {
    // Very old runtimes only - V8 Apps Script always supports it.
  }

  text = text
    // Bangla khanda-ta written as ত + ্ + ZWJ -> ৎ
    .replace(/\u09A4\u09CD\u200D/g, "\u09CE")
    // Nukta letters: always use the decomposed form (same as NFKC)
    .replace(/\u09DC/g, "\u09A1\u09BC")
    .replace(/\u09DD/g, "\u09A2\u09BC")
    .replace(/\u09DF/g, "\u09AF\u09BC")
    // Invisible / format characters (ZWSP, ZWNJ, ZWJ, LRM/RLM, BOM,
    // soft hyphen, word joiner, bidi controls...)
    .replace(
      /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]/g,
      ""
    )
    // All kinds of quotes / apostrophes / primes
    .replace(
      /[\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u201F\u2032\u2033\u2035\u2036\u00B4\u02BB\u02BC\u00AB\u00BB\u2039\u203A`"']/g,
      ""
    )
    // All kinds of dashes / minus signs -> "-"
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-");

  if (keepLineBreaks) {
    return text
      .replace(/\r\n?|[\u0085\u2028\u2029\u000B\u000C]/g, "\n")
      .replace(/[^\S\n]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{2,}/g, "\n")
      .trim();
  }

  return text.replace(/\s+/g, " ").trim();
}

function normalizeChapterNumber_(value) {
  const ordinals = {
    "প্রথম": "1",
    "দ্বিতীয়": "2",
    "দ্বিতীয়": "2",
    "তৃতীয়": "3",
    "তৃতীয়": "3",
    "চতুর্থ": "4",
    "পঞ্চম": "5",
    "ষষ্ঠ": "6",
    "সপ্তম": "7",
    "অষ্টম": "8",
    "নবম": "9",
    "দশম": "10",
    "একাদশ": "11",
    "দ্বাদশ": "12"
  };

  let text = String(value || "").replace(
    /প্রথম|দ্বিতীয়|দ্বিতীয়|তৃতীয়|তৃতীয়|চতুর্থ|পঞ্চম|ষষ্ঠ|সপ্তম|অষ্টম|নবম|দশম|একাদশ|দ্বাদশ/g,
    function(word) {
      return ordinals[word] || word;
    }
  );

  // [FIX] English-medium chapters are frequently labelled with a
  // spelled-out word instead of a digit, e.g. "Unit One: Education
  // and Life". Without this, extractChapterNumber_ could never
  // extract a number from that side, forcing every such chapter
  // through the brittle exact-text fallback comparison.
  const englishNumberWords = {
    "one": "1",
    "two": "2",
    "three": "3",
    "four": "4",
    "five": "5",
    "six": "6",
    "seven": "7",
    "eight": "8",
    "nine": "9",
    "ten": "10",
    "eleven": "11",
    "twelve": "12",
    "thirteen": "13",
    "fourteen": "14",
    "fifteen": "15"
  };

  text = text.replace(
    /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen)\b/gi,
    function(word) {
      return englishNumberWords[word.toLowerCase()] || word;
    }
  );

  return text;
}

function matchScore_(first, second) {
  const firstVariants =
    splitLocalizedVariants_(first);

  const secondVariants =
    splitLocalizedVariants_(second);

  let bestScore = 0;

  firstVariants.forEach(function(firstValue) {
    secondVariants.forEach(function(secondValue) {
      const normalizedFirst = norm_(firstValue);
      const normalizedSecond = norm_(secondValue);

      if (!normalizedFirst || !normalizedSecond) {
        return;
      }

      if (normalizedFirst === normalizedSecond) {
        bestScore = Math.max(bestScore, 1);
        return;
      }

      if (
        normalizedFirst.indexOf(normalizedSecond) !== -1 ||
        normalizedSecond.indexOf(normalizedFirst) !== -1
      ) {
        bestScore = Math.max(bestScore, 0.82);
        return;
      }

      const firstWords = words_(firstValue);
      const secondWords = words_(secondValue);

      if (!firstWords.length || !secondWords.length) {
        return;
      }

      const commonCount = firstWords.filter(
        function(word) {
          return secondWords.indexOf(word) !== -1;
        }
      ).length;

      bestScore = Math.max(
        bestScore,
        commonCount /
        Math.max(
          firstWords.length,
          secondWords.length
        )
      );
    });
  });

  return bestScore;
}

function words_(value) {
  return canonicalComparable_(value, false)
    .split(/\s+/)
    .filter(function(word) {
      return (
        word.length >= 2 ||
        /^\d+$/.test(word)
      );
    });
}

function norm_(value) {
  return canonicalComparable_(value, false)
    .replace(/\s+/g, "")
    .trim();
}

function firstValue_(values) {
  for (let index = 0; index < values.length; index++) {
    const value = values[index];

    if (
      value !== undefined &&
      value !== null &&
      String(value).trim() !== ""
    ) {
      return String(value).trim();
    }
  }

  return "";
}

function valueFromObjects_(objects, keys) {
  for (let objectIndex = 0;
       objectIndex < objects.length;
       objectIndex++) {
    const object = objects[objectIndex];

    if (!object || typeof object !== "object") {
      continue;
    }

    const value = firstValue_(
      keys.map(function(key) {
        return object[key];
      })
    );

    if (value) {
      return value;
    }
  }

  return "";
}

function getColValue_(row, headers, targetNames) {
  for (let targetIndex = 0;
       targetIndex < targetNames.length;
       targetIndex++) {
    const targetName =
      String(targetNames[targetIndex]).toLowerCase();

    const columnIndex = headers.findIndex(
      function(header) {
        return String(header || "")
          .trim()
          .toLowerCase() === targetName;
      }
    );

    if (
      columnIndex !== -1 &&
      row[columnIndex] !== undefined &&
      row[columnIndex] !== ""
    ) {
      return row[columnIndex];
    }
  }

  return "";
}

function findSourceHeaderRow_(data) {
  let bestRow = -1;
  let bestScore = 0;

  for (let rowIndex = 0;
       rowIndex < Math.min(data.length, 50);
       rowIndex++) {
    const rowKeys = data[rowIndex].map(function(value) {
      return norm_(value);
    });

    let score = 0;

    [
      "Date",
      "Class Date",
      "Time",
      "Start Time",
      "Subject",
      "Chapter",
      "Topic",
      "Class Title",
      "Course"
    ].forEach(function(header) {
      if (rowKeys.indexOf(norm_(header)) !== -1) {
        score++;
      }
    });

    if (score > bestScore) {
      bestScore = score;
      bestRow = rowIndex;
    }
  }

  return bestScore >= 4 ? bestRow : -1;
}

function reportDateValue_(value) {
  const cleaned = String(value || "")
    .replace(
      /,\s*(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s*$/i,
      ""
    )
    .trim();

  const parsed = new Date(cleaned);

  return isNaN(parsed.getTime())
    ? Number.MAX_SAFE_INTEGER
    : parsed.getTime();
}

function reportTimeValue_(value) {
  if (
    value instanceof Date &&
    !isNaN(value.getTime())
  ) {
    return (
      value.getHours() * 60 +
      value.getMinutes()
    );
  }

  const text = String(value || "").trim();

  const match = text.match(
    /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i
  );

  if (!match) {
    return Number.MAX_SAFE_INTEGER;
  }

  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const meridiem = String(
    match[3] || ""
  ).toUpperCase();

  if (meridiem === "AM" && hour === 12) {
    hour = 0;
  }

  if (meridiem === "PM" && hour < 12) {
    hour += 12;
  }

  return hour * 60 + minute;
}

function buildReportRowKey_(row) {
  return [0, 1, 2, 3, 4, 5, 6]
    .map(function(index) {
      const value = row[index];

      if (value instanceof Date && !isNaN(value.getTime())) {
        return value.toISOString();
      }

      return cleanText_(value).toLowerCase();
    })
    .join(" || ");
}

function statusColumnName_(column) {
  return {
    8: "Daily Exam",
    9: "Recorded Classes",
    10: "Lecture Slide/Slide",
    11: "Lecture Sheet"
  }[Number(column)] || String(column);
}

function statusColumnIndex_(nameOrNumber) {
  const asNumber = Number(nameOrNumber);

  if (
    asNumber >= REPORT_STATUS_FIRST_COLUMN_ &&
    asNumber <= REPORT_STATUS_LAST_COLUMN_
  ) {
    return asNumber;
  }

  const key = norm_(nameOrNumber);

  const names = {};
  names[norm_("Daily Exam")] = 8;
  names[norm_("Exam")] = 8;
  names[norm_("Recorded Classes")] = 9;
  names[norm_("Recorded Class")] = 9;
  names[norm_("Recorded")] = 9;
  names[norm_("Lecture Slide/Slide")] = 10;
  names[norm_("Lecture Slide")] = 10;
  names[norm_("Slide")] = 10;
  names[norm_("Lecture Sheet")] = 11;
  names[norm_("Sheet")] = 11;

  return names[key] || 0;
}

// ===== END PORTED =====

export {
  Logger,
  PROGRAM_ALIAS_RULES_,
  isSheetAuditableProgram_, parseMappings_, findMappingHeaderRow_, findMappings_, programKey_, subjectKey_,
  classCodeKey_, parseIDList_, buildIdPairs_, mergeAuditResults_, allStatus_, uniqueStrings_,
  findMatchingSteps_, evaluateContents_, normalizeTagId_, arrayFromApi_, localizedVariants_,
  normalizeLanguage_, detectLanguage_, getContentLinkData_, buildContentUrl_, extractUrl_,
  cleanText_, normalizeMatchText_, canonicalComparable_, getColValue_, findSourceHeaderRow_,
  reportDateValue_, reportTimeValue_, buildReportRowKey_, statusColumnName_, statusColumnIndex_,
  statusHasUrl_, statusIsListed_, localizedForLanguage_, norm_
};
