import Foundation

/// Approved avatars and nickname words. Mirrors src/lib/names.ts: the server
/// re-validates every choice, so change both files together.
struct AvatarOption: Identifiable {
    let id: String
    let emoji: String
    let label: String
    let background: UInt32
}

enum Names {
    static let avatars: [AvatarOption] = [
        AvatarOption(id: "otter", emoji: "🦦", label: "Otter", background: 0xFFE3C2),
        AvatarOption(id: "panda", emoji: "🐼", label: "Panda", background: 0xE4E9F2),
        AvatarOption(id: "penguin", emoji: "🐧", label: "Penguin", background: 0xD6ECFF),
        AvatarOption(id: "koala", emoji: "🐨", label: "Koala", background: 0xE8E2F8),
        AvatarOption(id: "fox", emoji: "🦊", label: "Fox", background: 0xFFD9C9),
        AvatarOption(id: "owl", emoji: "🦉", label: "Owl", background: 0xF2E6D3),
        AvatarOption(id: "turtle", emoji: "🐢", label: "Turtle", background: 0xD7F2DF),
        AvatarOption(id: "llama", emoji: "🦙", label: "Llama", background: 0xF9EBD8),
        AvatarOption(id: "hedgehog", emoji: "🦔", label: "Hedgehog", background: 0xEFE1D1),
        AvatarOption(id: "rabbit", emoji: "🐰", label: "Rabbit", background: 0xFCE4EC),
        AvatarOption(id: "octopus", emoji: "🐙", label: "Octopus", background: 0xFFDDE6),
        AvatarOption(id: "seal", emoji: "🦭", label: "Seal", background: 0xDDE8F0),
        AvatarOption(id: "whale", emoji: "🐳", label: "Whale", background: 0xD3EEFB),
        AvatarOption(id: "parrot", emoji: "🦜", label: "Parrot", background: 0xDDF5D0),
        AvatarOption(id: "giraffe", emoji: "🦒", label: "Giraffe", background: 0xFFF0C2),
        AvatarOption(id: "bee", emoji: "🐝", label: "Bee", background: 0xFFF3B8),
        AvatarOption(id: "ladybug", emoji: "🐞", label: "Ladybug", background: 0xFFDAD4),
        AvatarOption(id: "butterfly", emoji: "🦋", label: "Butterfly", background: 0xDCE7FF),
        AvatarOption(id: "cactus", emoji: "🌵", label: "Cactus", background: 0xDFF3D9),
        AvatarOption(id: "sunflower", emoji: "🌻", label: "Sunflower", background: 0xFFF1BF),
        AvatarOption(id: "mushroom", emoji: "🍄", label: "Mushroom", background: 0xFBE0D8),
        AvatarOption(id: "rocket", emoji: "🚀", label: "Rocket", background: 0xE1E4FB),
        AvatarOption(id: "rainbow", emoji: "🌈", label: "Rainbow", background: 0xF3E5FA),
        AvatarOption(id: "planet", emoji: "🪐", label: "Planet", background: 0xEDE3F7),
    ]

    static let adjectives = [
        "Sunny", "Clever", "Brave", "Cozy", "Jolly", "Lucky", "Mighty", "Nimble", "Plucky", "Quick",
        "Rosy", "Snappy", "Swift", "Witty", "Zesty", "Bouncy", "Breezy", "Bright", "Calm", "Cheery",
        "Daring", "Dapper", "Eager", "Gentle", "Golden", "Happy", "Hearty", "Keen", "Kind", "Lively",
        "Merry", "Mellow", "Noble", "Peppy", "Quirky", "Radiant", "Sparkly", "Spry", "Steady", "Trusty",
        "Upbeat", "Vivid", "Wise", "Zippy", "Cosmic", "Curious", "Friendly", "Groovy", "Jazzy", "Polite",
        "Speedy", "Stellar", "Twinkly", "Chipper", "Dandy", "Fearless", "Glowing", "Mindful", "Sunlit", "Tidy",
    ]

    static let nouns = [
        "Otter", "Panda", "Penguin", "Koala", "Falcon", "Fox", "Badger", "Owl", "Puffin", "Dolphin",
        "Turtle", "Llama", "Alpaca", "Hedgehog", "Rabbit", "Squirrel", "Walrus", "Narwhal", "Octopus", "Pelican",
        "Toucan", "Gecko", "Moose", "Beaver", "Raccoon", "Lemur", "Meerkat", "Sparrow", "Robin", "Comet",
        "Rocket", "Pancake", "Muffin", "Waffle", "Pretzel", "Noodle", "Biscuit", "Mango", "Acorn", "Maple",
        "Pebble", "Cactus", "Tulip", "Sprout", "Compass", "Lantern", "Meteor", "Nebula", "Glacier", "Canyon",
        "Kite", "Banjo", "Teapot", "Pinecone", "Starfish", "Firefly", "Bumblebee", "Snowflake", "Volcano", "Zebra",
    ]

    static let groupAdjectives = [
        "Clever", "Cosmic", "Curious", "Daring", "Golden", "Jolly", "Lucky", "Mighty", "Merry", "Nimble",
        "Plucky", "Speedy", "Stellar", "Sunny", "Witty", "Zesty", "Brave", "Cheery", "Groovy", "Trusty",
    ]

    static let groupNouns = [
        "Otters", "Pandas", "Penguins", "Owls", "Foxes", "Llamas", "Puffins", "Dolphins", "Narwhals", "Comets",
        "Rockets", "Pancakes", "Waffles", "Pretzels", "Noodles", "Acorns", "Pebbles", "Lanterns", "Meteors", "Fireflies",
        "Estimators", "Guessers", "Number Crunchers", "Ballparkers", "Sharpshooters",
    ]

    static func avatar(_ id: String) -> AvatarOption {
        avatars.first { $0.id == id } ?? avatars[0]
    }
}
