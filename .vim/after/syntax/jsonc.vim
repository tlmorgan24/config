" The bundled JSONC rules repeat whitespace on both sides of each line comment. Long runs of
" comments can cause exponential backtracking, freezing Vim when it checks a trailing comma.
" Consume whitespace once between comments, with each repetition starting at the next `//`.
syntax clear jsonTrailingCommaError
syntax match jsonTrailingCommaError /\(,\)\+\ze\_s*\(\/\/[^\n]*\n\_s*\)*[}\]]/
syntax match jsonTrailingCommaError /\(,\)\+\ze\_s*\/\*\_.*\*\/\_s*[}\]]/

" The string rule has the same repeated-whitespace problem. Keep the base JSON rule too.
syntax clear jsonStringMatch
syntax match jsonStringMatch /"\([^"]\|\\"\)\+"\ze[[:blank:]\r\n]*[,}\]]/ contains=jsonString
syntax match jsonStringMatch /"\([^"]\|\\"\)\+"\ze\_s*\(\/\/[^\n]*\n\_s*\)*[}\]]/ contains=jsonString
syntax match jsonStringMatch /"\([^"]\|\\"\)\+"\ze\_s*\/\*\_.*\*\/\_s*[}\]]/ contains=jsonString
