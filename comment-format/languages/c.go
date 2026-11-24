package languages

import (
	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"
)

func cRegions(source []byte) []cf.Region {
	return scan.Code(
		source,
		scan.Options{
			LineComments:       true,
			DocumentationLines: true,
			InnerDocumentation: true,
			Preprocessor:       true,
			Transform:          func(text string) scan.Projection { return scan.Splice(text, nil, nil) },
		},
	)
}
